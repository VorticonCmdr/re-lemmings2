/**
 * LOAD.RKO's file layer as the level setup sees it (asm/LOAD.asm): OpenFile / ReadBytes /
 * MoveFPtr / CloseFile / LoadFile / ParseIFF - the observable behaviour, not LOAD's own
 * scratch state (its shared chunk - file cache table, GSCM buffers, tag buffer - is not
 * reproduced; the differential tests leave that chunk out of the comparison).
 *
 * What is reproduced exactly, because callers depend on it:
 *  - The bytes delivered, the logical position and the forward-only GSCM seek (GscmSeek 0x852:
 *    a backwards seek fails and leaves the position where it is - ParseIFF ignores the CF).
 *  - ReadBytes' returned ES:DI. GSCM stream (GscmReadBytes 0x6BD): the destination is
 *    renormalised (ES += DI>>4, DI &= 0Fh) each time a request runs past the end of the
 *    buffered chunk, and only then; the copy itself is `rep movsb` inside ES (DI wraps at 64 KB).
 *    Plain DOS file (ReadBytesPlain 0x2E9): the data goes linearly through the far pointer
 *    (DosReadBytesChunked splits >= 64 KB into 32 KB reads with ES += 800h), then the caller's
 *    ES is kept and DI += the low word of the count.
 *  - ParseIFF (0x58D) / ParseIFFSections (0x653): FORM tag + length, type tag, then per section
 *    tag + big-endian length, the first matching handler called with DX:AX = length and the file
 *    at the section data, then an absolute seek to the section end (no pad byte for odd
 *    lengths); stops when the remaining FORM length reaches 0 or borrows.
 * GSCM chunks are expanded as LOAD's GscmLoadChunk does (= tools/src/lib/gscm.js's model); the
 * chunk boundaries are kept because they decide the ES:DI renormalisation above.
 */
import { gscmDecompress } from '../../lib/gscm.js'

const isGscm = (b) => b.length >= 8 && b[0] === 0x47 && b[1] === 0x53 && b[2] === 0x43 && b[3] === 0x4d

/** Decompressed bytes and the cumulative end offset of every chunk (LOAD loads them in order). */
export function gscmChunks(bytes) {
  const data = gscmDecompress(bytes)
  const ends = []
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let p = 8
  let out = 0
  while (p + 3 <= bytes.length && out < data.length) {
    p += 1
    const n = dv.getUint16(p, true); p += 2
    const names = bytes.subarray(p, p + n)
    const a = bytes.subarray(p + n, p + 2 * n)
    const b = bytes.subarray(p + 2 * n, p + 3 * n)
    p += 3 * n
    const len = new Array(256).fill(1)
    for (let i = 0; i < n; i++) len[names[i]] = len[a[i]] + len[b[i]]
    const dataLen = dv.getUint16(p, true); p += 2
    for (let i = 0; i < dataLen; i++) out += len[bytes[p + i]]
    p += dataLen
    ends.push(out)
  }
  return { data, ends }
}

const cache = new WeakMap()

/** An open file as OpenFile leaves it. `mem` = flat memory (Uint8Array, linear addresses). */
export class OpenedFile {
  constructor(raw) {
    if (isGscm(raw)) {
      if (!cache.has(raw)) cache.set(raw, gscmChunks(raw))
      const { data, ends } = cache.get(raw)
      this.gscm = true
      this.data = data
      this.ends = ends
      this.length = new DataView(raw.buffer, raw.byteOffset, 8).getUint32(4, true)
    } else {
      this.gscm = false
      this.data = raw
      this.length = raw.length
    }
    this.pos = 0
    this.chunk = -1 // index of the chunk in LOAD's buffer
    this.avail = 0 // bytes left in it
  }

  #loadChunk() {
    this.chunk++
    const start = this.chunk === 0 ? 0 : this.ends[this.chunk - 1]
    const end = this.ends[this.chunk]
    if (end === undefined) throw new Error('GSCM read past the last chunk (LOAD crashes here)')
    this.avail = end - start
  }

  /**
   * ReadBytes(DX:AX = count, ES:DI) -> {es, di} (the returned destination).
   * @param {Uint8Array} mem  flat memory
   */
  read(mem, count, es, di) {
    count >>>= 0
    if (!this.gscm) {
      const k = Math.min(count, this.data.length - this.pos)
      if (k === 0 && count) throw new Error('DOS read of 0 bytes (ReadBytes returns CF)')
      mem.set(this.data.subarray(this.pos, this.pos + k), (es << 4) + di)
      this.pos += k
      return { es, di: (di + count) & 0xffff }
    }
    if (count === 0) return { es, di }
    if (this.avail === 0) this.#loadChunk()
    const copy = (n) => {
      const base = es << 4
      for (let i = 0; i < n; i++) mem[base + ((di + i) & 0xffff)] = this.data[this.pos + i]
      di = (di + n) & 0xffff
      this.pos += n
    }
    while (count > this.avail) {
      const n = this.avail
      count -= n
      if (n) {
        copy(n)
        es = (es + (di >>> 4)) & 0xffff
        di &= 0x0f
      }
      this.#loadChunk()
    }
    copy(count)
    this.avail -= count
    return { es, di }
  }

  /** MoveFPtr(DX:CX = position) -> CF */
  seek(target) {
    if (!this.gscm) { this.pos = target; return 0 }
    let delta = target - this.pos
    if (delta < 0) return 1
    if (delta === 0) return 0
    if (this.avail === 0) this.#loadChunk()
    while (delta > this.avail) {
      delta -= this.avail
      this.pos += this.avail
      this.#loadChunk()
    }
    this.pos += delta
    this.avail -= delta
    return 0
  }

  /** bytes at the current position without moving (for big-endian length fields etc.) */
  readBytes(n) {
    const out = new Uint8Array(n)
    const r = this.read(out, n, 0, 0)
    void r
    return out
  }
}

/**
 * The file system the setup reads from: `readFile(dosPath)` returns the raw bytes of a game
 * file (path as the game spells it, e.g. 'styles\\classic.dat'), or null.
 */
export function openFile(readFile, path) {
  const raw = readFile(path)
  if (!raw) throw new Error(`OpenFile: ${path} not found (CF)`)
  return new OpenedFile(raw)
}

/** LoadFile (0x38F): the whole (decompressed) file to ES:DI. */
export function loadFile(readFile, mem, path, es, di) {
  const f = openFile(readFile, path)
  f.read(mem, f.length, es, di)
}

const be32 = (b) => ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0
const tag = (b) => String.fromCharCode(b[0], b[1], b[2], b[3])

/**
 * ParseIFF (0x58D): `handlers` maps a section tag ('L2LH', ...) to `fn(file, length)`; the
 * handler reads through `file.read(mem, count, es, di)`.
 */
export function parseIFF(readFile, path, handlers) {
  const f = openFile(readFile, path)
  let pos = 0
  const formTag = tag(f.readBytes(4))
  let remaining = be32(f.readBytes(4))
  pos += 8
  if (formTag !== 'FORM') throw new Error(`ParseIFF: ${path} is not a FORM file (the game prints a message)`)
  f.readBytes(4) // type tag, not checked
  pos += 4
  remaining = (remaining - 4) >>> 0
  while (remaining !== 0) {
    const t = tag(f.readBytes(4))
    const len = be32(f.readBytes(4))
    pos += 8
    remaining = (remaining - 8) >>> 0 // the original's borrow check is on the second subtraction only
    const h = handlers[t]
    if (h) h(f, len)
    pos += len
    f.seek(pos)
    if (remaining < len) break
    remaining -= len
  }
  return f
}
