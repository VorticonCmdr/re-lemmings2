/**
 * Snapshots of a play session (playcore.js) and their serialized form: the basis of save states,
 * rewind and "link to this moment" (play.js, replay.js).
 *
 * Everything that changes while a level runs is in four places (audited; the determinism tests
 * in tools/test/game/savestate.test.js would catch anything left out):
 *  - the machine's flat memory `m.mem` (1.1 MB: shared segment, module code, level blocks, PMASK,
 *    the EMS page frame), the lemming world's views (adapter.js) alias it;
 *  - the kernel memory manager `m.kmem` (slot table, stale segments; EMS bookkeeping);
 *  - the VGA hardware model (vga/hw.js: the four VRAM planes, the register files, the index /
 *    flip-flop / DAC-position scalars);
 *  - the frame context (l2/mainloop.js): the mouse as INT 33h reports it and the pushed-return
 *    count MLOut uses. (`driverLog`/`events`/`hw.log` are outputs consumed by the caller.)
 * PROCESS's code copy `w.code` is read-only and the EMS pool is not written during a level (the
 * sample bank), so neither is stored.
 *
 * Memory and VRAM are kept as 4 KB pages: `takeSnapshot(s, base)` shares every page that is
 * byte-identical to `base`'s, so a ring of snapshots one second apart costs only what changed
 * (typically ~10 memory + ~30-60 VRAM pages, ~200 KB, per second of play); the snapshot is
 * immutable once taken.
 *
 * Sound: what the chosen sound card left in memory (soundPoke: the L2.INI switches, the FX driver
 * handle, the SBLAST.VOC bank / staging buffer and their kernel slots) belongs to the session,
 * not to the moment: `restoreSnapshot` keeps the session's own, so a state saved with AdLib loads
 * into a Sound Blaster session and vice versa.
 */
import { SND } from './l2/sound.js'

export const PAGE = 0x1000
export const SNAPSHOT_VERSION = 1

/** the session's sound-config bytes in L2's shared chunk: [offset relative to L2, length] */
const SOUND_VARS = [[SND.IniMusic, 2], [SND.IniSoundFX, 2], [SND.FxHandle, 2], [SND.StagingHandle, 2], [SND.StagingPtr, 4], [SND.SampleHandle, 2], [SND.SampleOffsets, 0x200]]

function samePage(a, b) {
  if (a.length !== b.length) return false
  // 4-byte words: pages are 4 KB aligned slices
  const x = new Int32Array(a.buffer, a.byteOffset, a.length >> 2)
  const y = new Int32Array(b.buffer, b.byteOffset, b.length >> 2)
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false
  return true
}

function pagesOf(bytes, basePages) {
  const n = Math.ceil(bytes.length / PAGE)
  const out = new Array(n)
  for (let i = 0; i < n; i++) {
    const v = bytes.subarray(i * PAGE, Math.min(bytes.length, (i + 1) * PAGE))
    const b = basePages?.[i]
    out[i] = b && samePage(b, v) ? b : v.slice()
  }
  return out
}

function restorePages(bytes, pages) {
  for (let i = 0; i < pages.length; i++) bytes.set(pages[i], i * PAGE)
}

const HW_SCALARS = ['crtcIndex', 'dacW', 'dacR', 'seqIndex', 'gcIndex', 'attrIndex', 'attrFlip', 'biosCrtc']
const HW_ARRAYS = ['seq', 'gc', 'attr', 'crtc', 'dac', 'latch']

/**
 * @param {object} s  a play session (playcore.js createPlaySession)
 * @param {object} [base]  an earlier snapshot of the same session: identical pages are shared
 */
export function takeSnapshot(s, base) {
  const { m, hw, ctx } = s
  const k = m.kmem
  return {
    v: SNAPSHOT_VERSION,
    level: s.level,
    mem: pagesOf(m.mem, base?.mem),
    vram: hw.planes.map((p, i) => pagesOf(p, base?.vram[i])),
    hw: {
      ...Object.fromEntries(HW_ARRAYS.map((n) => [n, hw[n].slice()])),
      ...Object.fromEntries(HW_SCALARS.map((n) => [n, hw[n]])),
    },
    kmem: {
      slots: k.slots.map((x) => (x ? { ...x } : null)),
      stale: k.stale.slice(),
      ems: k.ems ? { free: k.ems.free, cursor: k.ems.cursor } : null,
    },
    ctx: { mouse: { ...ctx.mouse }, pushedReturns: ctx.pushedReturns },
  }
}

/** puts a session back to a snapshot (of any session of the same level; see the header for sound) */
export function restoreSnapshot(s, snap) {
  if (snap.v !== SNAPSHOT_VERSION) throw new Error(`snapshot version ${snap.v} (this page reads ${SNAPSHOT_VERSION})`)
  if (snap.level !== s.level) throw new Error(`snapshot of level ${snap.level}, session plays level ${s.level}`)
  const { m, hw, ctx } = s
  const k = m.kmem
  // the session's own sound state (see the header)
  const keep = SOUND_VARS.map(([o, n]) => m.mem.slice((m.S << 4) + m.L(o), (m.S << 4) + m.L(o) + n))
  const keepSlots = (s.soundSlots ?? []).map((i) => k.slots[i])
  restorePages(m.mem, snap.mem)
  for (let p = 0; p < 4; p++) restorePages(hw.planes[p], snap.vram[p])
  for (const n of HW_ARRAYS) hw[n].set(snap.hw[n])
  for (const n of HW_SCALARS) hw[n] = snap.hw[n]
  hw.log.length = 0
  k.slots = snap.kmem.slots.map((x) => (x ? { ...x } : null))
  k.stale = snap.kmem.stale.slice()
  ;(s.soundSlots ?? []).forEach((i, j) => { k.slots[i] = keepSlots[j] })
  SOUND_VARS.forEach(([o], j) => m.mem.set(keep[j], (m.S << 4) + m.L(o)))
  // the page frame now holds the snapshot's bytes: forget the mapping (the pool is authoritative)
  if (k.ems) k.ems.mapped.fill(-1)
  ctx.mouse = { ...snap.ctx.mouse }
  ctx.pushedReturns = snap.ctx.pushedReturns
  ctx.driverLog.length = 0
  ctx.events.length = 0
}

// ------------------------------------------------------------------------- serialized form

const MAGIC = 0x53324c // 'L2S'

/** snapshot -> bytes (uncompressed; see compress) */
export function encodeSnapshot(snap) {
  const meta = new TextEncoder().encode(JSON.stringify({
    v: snap.v,
    level: snap.level,
    hw: Object.fromEntries(HW_SCALARS.map((n) => [n, snap.hw[n]])),
    kmem: snap.kmem,
    ctx: snap.ctx,
    memPages: snap.mem.map((p) => p.length),
  }))
  const memLen = snap.mem.reduce((a, p) => a + p.length, 0)
  const vramLen = 4 * 0x10000
  const hwLen = HW_ARRAYS.reduce((a, n) => a + snap.hw[n].length, 0)
  const out = new Uint8Array(8 + meta.length + memLen + vramLen + hwLen)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, MAGIC, true)
  dv.setUint32(4, meta.length, true)
  out.set(meta, 8)
  let at = 8 + meta.length
  for (const p of snap.mem) { out.set(p, at); at += p.length }
  for (const plane of snap.vram) for (const p of plane) { out.set(p, at); at += p.length }
  for (const n of HW_ARRAYS) { out.set(snap.hw[n], at); at += snap.hw[n].length }
  return out
}

/** bytes -> snapshot */
export function decodeSnapshot(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (dv.getUint32(0, true) !== MAGIC) throw new Error('not a Lemmings 2 port save state')
  const metaLen = dv.getUint32(4, true)
  const meta = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + metaLen)))
  let at = 8 + metaLen
  const take = (n) => { const v = bytes.slice(at, at + n); at += n; return v }
  const mem = meta.memPages.map((n) => take(n))
  const vram = [0, 1, 2, 3].map(() => Array.from({ length: 0x10000 / PAGE }, () => take(PAGE)))
  const lens = { seq: 8, gc: 9, attr: 0x20, crtc: 0x19, dac: 0x300, latch: 4 }
  const hw = { ...meta.hw }
  for (const n of HW_ARRAYS) hw[n] = take(lens[n])
  return { v: meta.v, level: meta.level, mem, vram, hw, kmem: meta.kmem, ctx: meta.ctx }
}

/** total bytes a snapshot holds that `others` (earlier snapshots) do not share */
export function snapshotOwnBytes(snap, shared = new Set()) {
  let n = 0
  for (const p of [...snap.mem, ...snap.vram.flat()]) if (!shared.has(p)) n += p.length
  return n
}

// ------------------------------------------------------------------------- compression / text

async function pipe(bytes, stream) {
  const out = new Response(new Blob([bytes]).stream().pipeThrough(stream))
  return new Uint8Array(await out.arrayBuffer())
}
/** raw deflate (CompressionStream; browsers and Node 18+) */
export const deflate = (bytes) => pipe(bytes, new CompressionStream('deflate-raw'))
export const inflate = (bytes) => pipe(bytes, new DecompressionStream('deflate-raw'))

/** URL-safe base64 without padding */
export function toBase64Url(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
export function fromBase64Url(text) {
  const s = atob(text.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, ''))
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}

/** FNV-1a over bytes (tests, quick equality checks) */
export function hashBytes(bytes, h = 0x811c9dc5) {
  for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 0x01000193) }
  return h >>> 0
}

// ------------------------------------------------------------------------- browser storage

const DB = 'l2-port-states'
const STORE = 'states'
let dbp = null
function db() {
  dbp ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1)
    r.onupgradeneeded = () => r.result.createObjectStore(STORE)
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
  return dbp
}
async function tx(mode, fn) {
  const d = await db()
  return new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode)
    const req = fn(t.objectStore(STORE))
    t.oncomplete = () => resolve(req?.result)
    t.onerror = () => reject(t.error)
    t.onabort = () => reject(t.error)
  })
}

/**
 * Save-state records in IndexedDB, key `<level>:<slot>`:
 * {level, slot, savedAt (ms), frame, stats, thumb (Blob, PNG), state (deflated encodeSnapshot),
 *  replay (replay.js encodeReplay bytes up to `frame`)}
 */
export const stateStore = {
  put: (rec) => tx('readwrite', (s) => s.put(rec, `${rec.level}:${rec.slot}`)),
  get: (level, slot) => tx('readonly', (s) => s.get(`${level}:${slot}`)),
  delete: (level, slot) => tx('readwrite', (s) => s.delete(`${level}:${slot}`)),
  /** every record of a level (all slots) */
  async list(level) {
    const range = IDBKeyRange.bound(`${level}:`, `${level}:￿`)
    const recs = await tx('readonly', (s) => s.getAll(range))
    return recs ?? []
  },
}
