/**
 * Minimal ZIP reader and writer (writeZip, at the end) (DOM-free; browsers and Node 18+): enough for an archive of the original
 * game, e.g. a copy of the installed DOS directory. Reads the central directory, then each
 * entry's data through its local header; methods 0 (stored) and 8 (deflate, inflated with the
 * platform's DecompressionStream('deflate-raw')). No ZIP64, no encryption, no multi-disk.
 */

const SIG_EOCD = 0x06054b50
const SIG_CENTRAL = 0x02014b50
const SIG_LOCAL = 0x04034b50

export function isZip(bytes) {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4
}

async function inflateRaw(data) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/**
 * @param {Uint8Array} bytes  the whole archive
 * @returns {Promise<{path: string, bytes: Uint8Array}[]>}  file entries (directories left out),
 *   paths with '/' separators as stored
 */
export async function readZip(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // end of central directory: last 22 bytes + up to 64 KB of comment
  let eocd = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (dv.getUint32(i, true) === SIG_EOCD) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('not a ZIP archive (no end-of-central-directory record)')
  const count = dv.getUint16(eocd + 10, true)
  let p = dv.getUint32(eocd + 16, true)
  const out = []
  const dec = new TextDecoder('latin1')
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== SIG_CENTRAL) throw new Error(`ZIP: bad central directory entry ${n}`)
    const flags = dv.getUint16(p + 8, true)
    const method = dv.getUint16(p + 10, true)
    const csize = dv.getUint32(p + 20, true)
    const size = dv.getUint32(p + 24, true)
    const nameLen = dv.getUint16(p + 28, true)
    const extraLen = dv.getUint16(p + 30, true)
    const commentLen = dv.getUint16(p + 32, true)
    const local = dv.getUint32(p + 42, true)
    const path = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen)).replace(/\\/g, '/')
    p += 46 + nameLen + extraLen + commentLen
    if (path.endsWith('/')) continue
    if (flags & 1) throw new Error(`ZIP: ${path} is encrypted`)
    if (dv.getUint32(local, true) !== SIG_LOCAL) throw new Error(`ZIP: bad local header for ${path}`)
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true)
    const data = bytes.subarray(start, start + csize)
    let file
    if (method === 0) file = data.slice()
    else if (method === 8) file = await inflateRaw(data)
    else throw new Error(`ZIP: ${path} uses compression method ${method} (only stored / deflate are supported)`)
    if (file.length !== size) throw new Error(`ZIP: ${path} inflated to ${file.length} bytes, expected ${size}`)
    out.push({ path, bytes: file })
  }
  return out
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

/** CRC-32 (the ZIP / PNG one) of `bytes` */
export function crc32(bytes) {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

async function deflateRaw(data) {
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/** MS-DOS date and time words (local time; years before 1980 clamp to 1980) */
function dosDateTime(d) {
  const year = Math.max(1980, Math.min(2107, d.getFullYear()))
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  }
}

/**
 * Writes a ZIP archive (the counterpart of readZip): each entry stored, or deflated (via the
 * platform's CompressionStream('deflate-raw')) when `compress` and that is smaller. Paths use '/'
 * (backslashes are converted; a leading '/' is dropped). Names are written as Latin-1 bytes (no
 * UTF-8 flag: meant for DOS 8.3 names). No ZIP64: under 4 GB and 65535 entries.
 * @param {{path: string, bytes: Uint8Array, date?: Date}[]} entries
 * @param {{compress?: boolean}} [o]
 * @returns {Promise<Uint8Array>}
 */
export async function writeZip(entries, { compress = true } = {}) {
  if (entries.length > 0xffff) throw new Error('ZIP: too many entries')
  const locals = []
  const centrals = []
  let off = 0
  const now = new Date()
  for (const e of entries) {
    const path = e.path.replace(/\\/g, '/').replace(/^\/+/, '')
    const name = new Uint8Array(path.length)
    for (let i = 0; i < path.length; i++) {
      const c = path.charCodeAt(i)
      if (c > 0xff) throw new Error(`ZIP: ${path}: only Latin-1 names are supported`)
      name[i] = c
    }
    const raw = e.bytes ?? new Uint8Array(0)
    let method = 0
    let data = raw
    if (compress && raw.length > 0) {
      const d = await deflateRaw(raw)
      if (d.length < raw.length) { method = 8; data = d }
    }
    const crc = crc32(raw)
    const { time, date } = dosDateTime(e.date ?? now)
    const lh = new DataView(new ArrayBuffer(30))
    lh.setUint32(0, SIG_LOCAL, true)
    lh.setUint16(4, 20, true) // version needed: 2.0
    lh.setUint16(6, 0, true) // flags
    lh.setUint16(8, method, true)
    lh.setUint16(10, time, true)
    lh.setUint16(12, date, true)
    lh.setUint32(14, crc, true)
    lh.setUint32(18, data.length, true)
    lh.setUint32(22, raw.length, true)
    lh.setUint16(26, name.length, true)
    lh.setUint16(28, 0, true)
    const ch = new DataView(new ArrayBuffer(46))
    ch.setUint32(0, SIG_CENTRAL, true)
    ch.setUint16(4, 20, true) // made by: MS-DOS, 2.0
    ch.setUint16(6, 20, true)
    ch.setUint16(8, 0, true)
    ch.setUint16(10, method, true)
    ch.setUint16(12, time, true)
    ch.setUint16(14, date, true)
    ch.setUint32(16, crc, true)
    ch.setUint32(20, data.length, true)
    ch.setUint32(24, raw.length, true)
    ch.setUint16(28, name.length, true)
    // extra, comment, disk start, internal attributes: 0; external attributes: 0x20 (archive)
    ch.setUint32(38, 0x20, true)
    ch.setUint32(42, off, true)
    locals.push(new Uint8Array(lh.buffer), name, data)
    centrals.push(new Uint8Array(ch.buffer), name)
    off += 30 + name.length + data.length
    if (off > 0xffffffff) throw new Error('ZIP: archive too large (no ZIP64)')
  }
  const cdSize = centrals.reduce((n, p) => n + p.length, 0)
  const eocd = new DataView(new ArrayBuffer(22))
  eocd.setUint32(0, SIG_EOCD, true)
  eocd.setUint16(8, entries.length, true)
  eocd.setUint16(10, entries.length, true)
  eocd.setUint32(12, cdSize, true)
  eocd.setUint32(16, off, true)
  const parts = [...locals, ...centrals, new Uint8Array(eocd.buffer)]
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let p = 0
  for (const a of parts) { out.set(a, p); p += a.length }
  return out
}
