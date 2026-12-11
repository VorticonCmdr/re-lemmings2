import { describe, it, expect } from 'vitest'
import { slotPath, slotOfPath, slotParts, slotOf, isValidSlot, slotLabel, PRACTICE_SLOTS } from '../../src/editor/slots.js'

describe('level slots', () => {
  it('maps tribe/level to LEVELnnn and back', () => {
    expect(slotPath(7)).toBe('LEVELS/LEVEL007.DAT')
    expect(slotOfPath('levels/LEVEL113.dat')).toBe(113)
    expect(slotOfPath('readme.txt')).toBe(-1)
    expect(slotParts(113)).toEqual({ tribe: 11, level: 4 })
    expect(slotOf(11, 4)).toBe(113)
    for (let n = 0; n < 120; n++) { const { tribe, level } = slotParts(n); expect(slotOf(tribe, level)).toBe(n) }
  })
  it('knows the valid slots', () => {
    expect(isValidSlot(0)).toBe(true)
    expect(isValidSlot(119)).toBe(true)
    expect(isValidSlot(120)).toBe(false)
    for (const p of PRACTICE_SLOTS) expect(isValidSlot(p)).toBe(true)
    expect(isValidSlot(905)).toBe(false)
    expect(slotLabel(12)).toBe('Beach 3')
    expect(slotLabel(906)).toBe('Practice 2')
  })
})
