// The ZIP writer (src/lib/zip.js writeZip), checked against the reader (readZip) and the CRC-32
// the format uses. Real game files as content where it matters (deflated level / style data),
// plus the edge cases: an empty file, incompressible data, stored-only archives.
import { describe, it, expect } from 'vitest'
import { readAsset } from './testutil.js'
import { readZip, writeZip, isZip, crc32 } from '../src/lib/zip.js'

const enc = (s) => new TextEncoder().encode(s)

/** deterministic incompressible bytes */
function noise(n, seed = 1) {
  const b = new Uint8Array(n)
  let x = seed
  for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) >>> 0; b[i] = x >>> 24 }
  return b
}

describe('writeZip', () => {
  it('computes the standard CRC-32', () => {
    expect(crc32(enc('123456789'))).toBe(0xcbf43926)
    expect(crc32(new Uint8Array(0))).toBe(0)
  })

  it('round-trips through readZip: deflated, incompressible, empty, nested paths', async () => {
    const entries = [
      { path: 'LEVELS/LEVEL010.DAT', bytes: readAsset('LEVELS/LEVEL010.DAT') },
      { path: 'STYLES/BEACH.DAT', bytes: readAsset('STYLES/BEACH.DAT') },
      { path: 'TEXT.TXT', bytes: enc('hello hello hello hello hello hello hello') },
      { path: 'NOISE.BIN', bytes: noise(5000) },
      { path: 'EMPTY.DAT', bytes: new Uint8Array(0) },
      { path: 'a\\b\\WIN.TXT', bytes: enc('backslashes become slashes') },
    ]
    const zip = await writeZip(entries)
    expect(isZip(zip)).toBe(true)
    const back = await readZip(zip)
    expect(back.map((e) => e.path)).toEqual(['LEVELS/LEVEL010.DAT', 'STYLES/BEACH.DAT', 'TEXT.TXT', 'NOISE.BIN', 'EMPTY.DAT', 'a/b/WIN.TXT'])
    for (let i = 0; i < entries.length; i++) expect(back[i].bytes).toEqual(entries[i].bytes)
  })

  it('deflates only what gets smaller, and stores everything with compress: false', async () => {
    const text = enc('x'.repeat(4000))
    const rnd = noise(3000, 7)
    const methods = (zip) => {
      const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
      const out = []
      let p = dv.getUint32(zip.length - 22 + 16, true)
      for (let n = dv.getUint16(zip.length - 22 + 10, true); n > 0; n--) {
        out.push(dv.getUint16(p + 10, true))
        p += 46 + dv.getUint16(p + 28, true) + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true)
      }
      return out
    }
    const z1 = await writeZip([{ path: 'T', bytes: text }, { path: 'R', bytes: rnd }, { path: 'E', bytes: new Uint8Array(0) }])
    expect(methods(z1)).toEqual([8, 0, 0])
    expect(z1.length).toBeLessThan(text.length)
    const z2 = await writeZip([{ path: 'T', bytes: text }, { path: 'R', bytes: rnd }], { compress: false })
    expect(methods(z2)).toEqual([0, 0])
    const back = await readZip(z2)
    expect(back[0].bytes).toEqual(text)
    expect(back[1].bytes).toEqual(rnd)
  })

  it('writes the CRC, sizes and DOS date of each entry', async () => {
    const bytes = readAsset('LEVELS/LEVEL000.DAT')
    const zip = await writeZip([{ path: 'L.DAT', bytes, date: new Date(2024, 4, 17, 13, 45, 30) }])
    const dv = new DataView(zip.buffer)
    expect(dv.getUint32(14, true)).toBe(crc32(bytes))
    expect(dv.getUint32(22, true)).toBe(bytes.length)
    expect(dv.getUint16(10, true)).toBe((13 << 11) | (45 << 5) | 15)
    expect(dv.getUint16(12, true)).toBe(((2024 - 1980) << 9) | (5 << 5) | 17)
  })

  it('writes an empty archive', async () => {
    const zip = await writeZip([])
    expect(zip.length).toBe(22)
    expect(await readZip(zip)).toEqual([])
  })
})
