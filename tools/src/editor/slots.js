/**
 * Level slots: the game addresses a level only by number, LEVELS\LEVELnnn.DAT with nnn =
 * tribe * 10 + level (000-119); the practice screen uses 904/906/908/910 and ignores the file's
 * skills. An exported level replaces one slot. DOM-free.
 */
import { TRIBES } from '../ui/names.js'

export const PRACTICE_SLOTS = [904, 906, 908, 910]
export const isPracticeSlot = (n) => PRACTICE_SLOTS.includes(n)
export const isTribeSlot = (n) => Number.isInteger(n) && n >= 0 && n < 120
export const isValidSlot = (n) => isTribeSlot(n) || isPracticeSlot(n)

/** 'LEVELS/LEVEL007.DAT' */
export const slotPath = (n) => `LEVELS/LEVEL${String(n).padStart(3, '0')}.DAT`
export const slotFile = (n) => `LEVEL${String(n).padStart(3, '0')}.DAT`

/** the slot number of a level file path, or -1 */
export function slotOfPath(path) {
  const m = /level(\d+)\.dat$/i.exec(path ?? '')
  return m ? Number(m[1]) : -1
}

/** {tribe, level} (level 1-10) of a tribe slot */
export const slotParts = (n) => ({ tribe: Math.floor(n / 10), level: (n % 10) + 1 })
export const slotOf = (tribe, level) => tribe * 10 + (level - 1)

/** 'Beach 3' / 'Practice 2' */
export function slotLabel(n) {
  if (isPracticeSlot(n)) return `Practice ${PRACTICE_SLOTS.indexOf(n) + 1}`
  if (!isTribeSlot(n)) return `Slot ${n}`
  const { tribe, level } = slotParts(n)
  return `${TRIBES[tribe]} ${level}`
}
