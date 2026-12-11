/**
 * SAVE.DAT, the savegame file - as L2.RKO reads and writes it (SaveGameScreen 0x803,
 * LoadSaveFile 0x8C7, LoadGameScreen 0x918; validated byte for byte against files the original
 * code writes in the emulator, tools/test/game/frontend/). No FORM wrapper, no compression:
 *
 *   0x000  8 slot names, 25 bytes each (0xC8): NUL-terminated; an empty slot is
 *          '<Unsaved Position>' (L2 code 0x9D2, copied when SAVE.DAT does not exist yet). L2 saves
 *          the 25 bytes as SAVE.GAL leaves them, so bytes after the NUL can be a previous name's
 *          tail - kept in `nameBytes` for a byte-exact round trip.
 *   0x0C8  8 slots of 0x1E2 bytes, slot n at 0xC8 + n*0x1E2: a verbatim copy of the game's
 *          progress memory (L2 shared 291Bh..2AFCh):
 *            +0x000  12 tribes x 10 levels x {u16 LE best lemmings saved, u16 LE medal
 *                    (0 none, 1 bronze, 2 silver, 3 gold)}, record (tribe*10 + level)*4
 *            +0x1E0  u16 LE current tribe (the tribe map's selection; 1 in an empty slot)
 *   total 0xFD8 bytes; the game always writes the whole file.
 *
 * Corrections to docs/lemmings_2_save_file_format.txt: the names end at 0xC7 (data from 0xC8);
 * the "40-byte tribe record" is 10 per-level records of 4 bytes, and its fields are 16-bit words
 * (saved, medal), not bytes with unknown fillers; an empty slot's last-tribe word is 1.
 */

export const SAVE_SIZE = 0xfd8
export const SLOT_COUNT = 8
export const NAME_SIZE = 25
export const SLOT_SIZE = 0x1e2
export const SLOTS_OFFSET = 0xc8
export const EMPTY_NAME = '<Unsaved Position>'

/** @returns {{slots: {name: string, tribes: {levels: {saved: number, medal: number}[]}[], lastTribe: number}[]}} */
export function parseSave(bytes) {
  if (bytes.length < SAVE_SIZE) throw new Error(`SAVE.DAT too short: ${bytes.length} < ${SAVE_SIZE}`)
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const slots = []
  for (let s = 0; s < SLOT_COUNT; s++) {
    let name = ''
    const nameBytes = bytes.slice(s * NAME_SIZE, (s + 1) * NAME_SIZE)
    for (let i = 0; i < NAME_SIZE; i++) {
      const c = bytes[s * NAME_SIZE + i]
      if (!c) break
      name += String.fromCharCode(c)
    }
    const base = SLOTS_OFFSET + s * SLOT_SIZE
    const tribes = []
    for (let t = 0; t < 12; t++) {
      const levels = []
      for (let l = 0; l < 10; l++) {
        const o = base + (t * 10 + l) * 4
        levels.push({ saved: v.getInt16(o, true), medal: v.getUint16(o + 2, true) })
      }
      tribes.push({ levels })
    }
    slots.push({ name, nameBytes, tribes, lastTribe: v.getUint16(base + 0x1e0, true) })
  }
  return { slots }
}

/** the inverse of parseSave (names over 24 characters are cut; `nameBytes` is used when it still holds `name`) */
export function serializeSave({ slots }) {
  const bytes = new Uint8Array(SAVE_SIZE)
  const v = new DataView(bytes.buffer)
  slots.forEach((slot, s) => {
    const name = slot.name.slice(0, NAME_SIZE - 1)
    const nb = slot.nameBytes
    if (nb && nb.length === NAME_SIZE && String.fromCharCode(...nb.subarray(0, name.length + 1)) === `${name}\0`) {
      bytes.set(nb, s * NAME_SIZE)
    } else for (let i = 0; i < name.length; i++) bytes[s * NAME_SIZE + i] = name.charCodeAt(i) & 0xff
    const base = SLOTS_OFFSET + s * SLOT_SIZE
    slot.tribes.forEach((tribe, t) => tribe.levels.forEach((lv, l) => {
      const o = base + (t * 10 + l) * 4
      v.setInt16(o, lv.saved, true)
      v.setUint16(o + 2, lv.medal, true)
    }))
    v.setUint16(base + 0x1e0, slot.lastTribe, true)
  })
  return bytes
}

/** what the game starts from when SAVE.DAT does not exist (LoadSaveFile's default image) */
export function emptySave() {
  const level = () => ({ saved: 0, medal: 0 })
  return {
    slots: Array.from({ length: SLOT_COUNT }, () => ({
      name: EMPTY_NAME,
      nameBytes: Uint8Array.from({ length: NAME_SIZE }, (_, i) => EMPTY_NAME.charCodeAt(i) || 0),
      tribes: Array.from({ length: 12 }, () => ({ levels: Array.from({ length: 10 }, level) })),
      lastTribe: 1,
    })),
  }
}
