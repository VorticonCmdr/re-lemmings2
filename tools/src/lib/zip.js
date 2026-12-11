/**
 * Minimal ZIP reader (DOM-free; browsers and Node 18+): enough for an archive of the original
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
