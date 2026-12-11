import { describe, it, expect } from 'vitest'
import { gscmDecompress } from '../src/lib/gscm.js'
import { parseForm } from '../src/lib/iff.js'
import { readAsset, listAssets } from './testutil.js'

describe('parseForm', () => {
  const files = [...listAssets('STYLES', 'dat'), ...listAssets('LEVELS', 'dat'), ...listAssets('FRONTEND/GFXIFFS', 'iff'), ...listAssets('INTRODAT/GFXIFFS', 'iff'), 'INTERN.DAT', 'MASKS.DAT', 'VSTYLE.DAT']

  it.each(files)('walks %s sections to exactly EOF', (rel) => {
    const bytes = gscmDecompress(readAsset(rel))
    const form = parseForm(bytes)
    expect(form.order.length).toBeGreaterThan(0)
  })

  it('style files expose the 12 documented sections in order', () => {
    const bytes = gscmDecompress(readAsset('STYLES/MEDIEVAL.DAT'))
    const form = parseForm(bytes)
    expect(form.type).toBe('L2VG')
    expect(form.order).toEqual(['L2CL', 'L2SS', 'L2SF', 'L2SA', 'L2SI', 'L2BE', 'L2OB', 'L2BF', 'L2BA', 'L2BI', 'L2BL', 'L2BS'])
  })

  it('level files expose the 4 documented sections in order', () => {
    const bytes = gscmDecompress(readAsset('LEVELS/LEVEL001.DAT'))
    const form = parseForm(bytes)
    expect(form.type).toBe('L2LV')
    expect(form.order).toEqual(['L2LH', 'L2MH', 'L2MP', 'L2BO'])
  })

  it('IFF files expose the 8 documented sections in order', () => {
    const bytes = gscmDecompress(readAsset('FRONTEND/GFXIFFS/PRACTICE.IFF'))
    const form = parseForm(bytes)
    expect(form.type).toBe('L2VG')
    expect(form.order).toEqual(['L2SS', 'L2SF', 'L2SA', 'L2SI', 'L2PD', 'L2PI', 'L2TM', 'L2TI'])
  })

  it('VSTYLE.DAT has the same 8-section shape as an IFF file (docs: "same as map.iff")', () => {
    const bytes = gscmDecompress(readAsset('VSTYLE.DAT'))
    const form = parseForm(bytes)
    expect(form.type).toBe('L2VG')
    expect(form.order).toEqual(['L2SS', 'L2SF', 'L2SA', 'L2SI', 'L2PD', 'L2PI', 'L2TM', 'L2TI'])
  })

  it('VLEMMS.DAT is type L2VL with 0x7a LM?? sections (correcting l2ss.txt, which says L2VG)', () => {
    const bytes = gscmDecompress(readAsset('VLEMMS.DAT'))
    const form = parseForm(bytes)
    expect(form.type).toBe('L2VL')
    expect(form.order.length).toBe(0x7a)
    for (const tag of form.order) expect(tag.startsWith('LM')).toBe(true)
  })
})
