import { describe, it, expect } from 'vitest'
import { gscmDecompress } from '../src/lib/gscm.js'
import { readAsset, listAssets } from './testutil.js'

// Files known to NOT be GSCM-compressed (raw framelist / bitmap formats).
const UNCOMPRESSED = new Set(['/ICONS.DAT', '/FONT.DAT'])

describe('gscmDecompress', () => {
  it('passes through data with no GSCM magic unchanged', () => {
    const raw = new Uint8Array([1, 2, 3, 4])
    expect(gscmDecompress(raw)).toBe(raw)
  })

  const dats = [...listAssets('STYLES', 'dat'), ...listAssets('LEVELS', 'dat'), ...listAssets('FRONTEND', 'iff'), ...listAssets('INTRODAT', 'iff'), 'VLEMMS.DAT', 'INTERN.DAT', 'MASKS.DAT', 'PANEL.DAT', 'POINTER.DAT', 'VSTYLE.DAT']

  it.each(dats)('decompresses %s to its declared size', (rel) => {
    const bytes = readAsset(rel)
    const isGscm = bytes[0] === 0x47 && bytes[1] === 0x53 && bytes[2] === 0x43 && bytes[3] === 0x4d
    const out = gscmDecompress(bytes)
    if (isGscm) {
      const declared = new DataView(bytes.buffer, bytes.byteOffset).getUint32(4, true)
      expect(out.length).toBe(declared)
    } else {
      expect(out).toBe(bytes)
    }
  })

  it.each([...UNCOMPRESSED])('%s has no GSCM magic', (rel) => {
    const bytes = readAsset(rel)
    expect(gscmDecompress(bytes)).toBe(bytes)
  })
})

describe('full-screen bitmaps (320x200, no FORM wrapper)', () => {
  const screens = [...listAssets('FRONTEND/SCREENS', 'dat'), ...listAssets('INTRODAT/BCKGRNDS', 'dat')]

  it.each(screens)('%s decompresses to exactly 320*200 bytes', (rel) => {
    const out = gscmDecompress(readAsset(rel))
    expect(out.length).toBe(320 * 200)
  })
})
