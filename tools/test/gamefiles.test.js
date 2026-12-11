// Loading the game from user-supplied files: the ZIP reader (src/lib/zip.js) and picking the
// game directory out of an archive or folder (src/lib/gamefiles.js). The archives are built here
// from the real game files, laid out like a typical copy of the game: a top folder, junk entries,
// deflated and stored members.
import { describe, it, expect } from 'vitest'
import { readAsset, listAssets } from './testutil.js'
import { readZip, isZip } from '../src/lib/zip.js'
import { collectGameFiles, REQUIRED_FILES, gameKey } from '../src/lib/gamefiles.js'

function crc32(b) {
  let c = ~0
  for (let i = 0; i < b.length; i++) {
    c ^= b[i]
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return ~c >>> 0
}

async function deflateRaw(b) {
  const s = new Blob([b]).stream().pipeThrough(new CompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(s).arrayBuffer())
}

/** a ZIP of `entries` ({path, bytes, store?}; a path ending in '/' is a directory entry) */
async function makeZip(entries) {
  const parts = []
  const central = []
  let off = 0
  const enc = new TextEncoder()
  for (const e of entries) {
    const name = enc.encode(e.path)
    const raw = e.bytes ?? new Uint8Array(0)
    const method = e.store || !raw.length ? 0 : 8
    const data = method ? await deflateRaw(raw) : raw
    const lh = new DataView(new ArrayBuffer(30))
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(8, method, true)
    lh.setUint32(14, crc32(raw), true); lh.setUint32(18, data.length, true); lh.setUint32(22, raw.length, true); lh.setUint16(26, name.length, true)
    const ch = new DataView(new ArrayBuffer(46))
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(10, method, true)
    ch.setUint32(16, crc32(raw), true); ch.setUint32(20, data.length, true); ch.setUint32(24, raw.length, true); ch.setUint16(28, name.length, true)
    ch.setUint32(42, off, true)
    parts.push(new Uint8Array(lh.buffer), name, data)
    central.push(new Uint8Array(ch.buffer), name)
    off += 30 + name.length + data.length
  }
  const cdSize = central.reduce((n, p) => n + p.length, 0)
  const eocd = new DataView(new ArrayBuffer(22))
  eocd.setUint32(0, 0x06054b50, true); eocd.setUint16(8, entries.length, true); eocd.setUint16(10, entries.length, true)
  eocd.setUint32(12, cdSize, true); eocd.setUint32(16, off, true)
  const all = [...parts, ...central, new Uint8Array(eocd.buffer)]
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0))
  let p = 0
  for (const a of all) { out.set(a, p); p += a.length }
  return out
}

const GAME = [...REQUIRED_FILES, 'L2.EXE', 'MUSIC/ADLIB.BIN', 'LEVELS/LEVEL001.DAT', 'FRONTEND/GFXIFFS/MENU.IFF']

describe('loading the game from a ZIP or folder', () => {
  it('reads a ZIP of the game (top folder, junk, stored and deflated members) back byte for byte', async () => {
    const entries = [
      { path: 'Lemm2/' },
      ...GAME.map((p, i) => ({ path: `Lemm2/${p}`, bytes: readAsset(p), store: i % 3 === 0 })),
      { path: '__MACOSX/Lemm2/._L2.EXE', bytes: new Uint8Array([1, 2, 3]) },
      { path: 'Lemm2/.DS_Store', bytes: new Uint8Array([0]) },
      { path: 'Lemm2/BACKUP/L2.EXE', bytes: new Uint8Array([9]) }, // deeper: not the game directory
    ]
    const zip = await makeZip(entries)
    expect(isZip(zip)).toBe(true)
    const read = await readZip(zip)
    expect(read.length).toBe(entries.filter((e) => !e.path.endsWith('/')).length)
    const { files, root, missing } = collectGameFiles(read)
    expect(root).toBe('Lemm2/')
    expect(missing).toEqual([])
    const byKey = new Map(files.map((f) => [gameKey(f.path), f.bytes]))
    for (const p of GAME) expect(byKey.get(gameKey(p)), p).toEqual(readAsset(p))
    expect(byKey.has('__macosx/lemm2/._l2.exe')).toBe(false)
    expect(byKey.has('.ds_store')).toBe(false)
    expect(byKey.get('backup/l2.exe')).toEqual(new Uint8Array([9]))
  })

  it('takes a folder as the browser gives it (paths under the chosen directory), and reports what is missing', () => {
    const folder = GAME.filter((p) => p !== 'VGA.RKO').map((p) => ({ path: `L2\\${p.replace(/\//g, '\\')}`, bytes: new Uint8Array([1]) }))
    const { files, root, missing } = collectGameFiles(folder)
    expect(root).toBe('L2/')
    expect(files.some((f) => f.path === 'STYLES/CLASSIC.DAT')).toBe(true)
    expect(missing).toEqual(['VGA.RKO'])
  })

  it('loose files without any marker are kept as given', () => {
    const { files, root, missing } = collectGameFiles([{ path: 'LEVEL000.DAT', bytes: new Uint8Array([1]) }])
    expect(root).toBe(null)
    expect(files.map((f) => f.path)).toEqual(['LEVEL000.DAT'])
    expect(missing.length).toBe(REQUIRED_FILES.length)
  })

  it('every required file exists in the game', () => {
    const all = new Set(listAssets('').map(gameKey))
    for (const f of REQUIRED_FILES) expect(all.has(gameKey(f)), f).toBe(true)
  })

  it('rejects what it cannot read', async () => {
    await expect(readZip(new Uint8Array(100))).rejects.toThrow(/not a ZIP/)
  })
})
