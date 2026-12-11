import { Reader } from './reader.js'

/**
 * Palette extraction and the palette-source table for files that carry no
 * palette of their own. All RGB components come out of the files as 6-bit
 * values (0-63) and must be scaled by 4 to get standard 8-bit RGB.
 */

/**
 * L2CL section (style files): 128 colors, indexes 0-127. Indexes 128-255
 * are reserved for the GUI and are not stored here.
 * @param {Uint8Array} sectionBytes
 * @returns {[number, number, number][]}
 */
export function readL2CLPalette(sectionBytes) {
  const r = new Reader(sectionBytes)
  r.u16le() // unknown, observed to always be 1
  const palette = []
  for (let i = 0; i < 128; i++) {
    palette.push([r.u8() * 4, r.u8() * 4, r.u8() * 4])
  }
  return palette
}

/**
 * L2PD/L2PI sections (IFF files): a small pool of palettes, selected by ID.
 * Offsets in both sections are stored without accounting for each entry's
 * own 2-byte size prefix, so the real offset is `stored + 2*id`
 * (docs/lemmings_2_style_file_format_l2gfx.txt and l2ss.txt both note this;
 * verified here against docs/Lemmings 2 File Formats.html's independent
 * geoo-derived reference reader).
 *
 * @param {Map<string, Uint8Array>} sections a parsed FORM's `sections` map
 * @param {number} paletteId
 * @returns {[number, number, number][]}
 */
export function readIffPalette(sections, paletteId) {
  const pi = sections.get('L2PI')
  const pd = sections.get('L2PD')
  if (!pi || !pd) throw new Error('readIffPalette: missing L2PI/L2PD sections')

  const piReader = new Reader(pi)
  const count = piReader.u16le()
  if (paletteId < 0 || paletteId >= count) {
    throw new Error(`readIffPalette: id ${paletteId} out of range (0..${count - 1})`)
  }
  piReader.seek(2 + 2 * paletteId)
  const palOffset = piReader.u16le()

  const pdReader = new Reader(pd)
  pdReader.seek(2 + palOffset + 2 * paletteId)
  const sizeBytes = pdReader.u16le()
  const n = sizeBytes / 3
  const palette = []
  for (let i = 0; i < n; i++) {
    palette.push([pdReader.u8() * 4, pdReader.u8() * 4, pdReader.u8() * 4])
  }
  return palette
}

/**
 * Declarative table of external palette sources for files that carry no
 * palette of their own (docs/lemmings_2_bitmap_file_format_l2bitmap.txt
 * "Contents", plus the RAW-format comment in
 * docs/lemmings_2_sprite_file_format_l2ss.cpp for ICONS.DAT).
 *
 * `indexDiff` is subtracted from every stored palette-index byte before
 * the lookup (PANEL.DAT/POINTER.DAT/ICONS.DAT store indexes offset by
 * 0x80 into the IFF's high palette range).
 *
 * BLACK.DAT needs no palette (it's a constant black screen); it's included
 * here anyway for completeness, pointing at any palette, since index 0
 * resolves to black in every palette in this game.
 */
export const EXTERNAL_PALETTES = {
  'FONT.DAT': { source: 'FRONTEND/GFXIFFS/PRACTICE.IFF', paletteId: 1, indexDiff: 0 },
  'PANEL.DAT': { source: 'FRONTEND/GFXIFFS/PRACTICE.IFF', paletteId: 1, indexDiff: 0x80 },
  'POINTER.DAT': { source: 'FRONTEND/GFXIFFS/PRACTICE.IFF', paletteId: 1, indexDiff: 0x80 },
  'ICONS.DAT': { source: 'FRONTEND/GFXIFFS/PRACTICE.IFF', paletteId: 1, indexDiff: 0x80 },
  'FRONTEND/SCREENS/ROCKWALL.DAT': { source: 'FRONTEND/GFXIFFS/PRACTICE.IFF', paletteId: 1, indexDiff: 0 },
  'FRONTEND/SCREENS/AWARD.DAT': { source: 'FRONTEND/GFXIFFS/AWARD.IFF', paletteId: 1, indexDiff: 0 },
  'FRONTEND/SCREENS/END1.DAT': { source: 'FRONTEND/GFXIFFS/END.IFF', paletteId: 1, indexDiff: 0 },
  'FRONTEND/SCREENS/END2.DAT': { source: 'FRONTEND/GFXIFFS/END.IFF', paletteId: 1, indexDiff: 0 },
  'FRONTEND/SCREENS/END3.DAT': { source: 'FRONTEND/GFXIFFS/END.IFF', paletteId: 1, indexDiff: 0 },
  'FRONTEND/SCREENS/END4.DAT': { source: 'FRONTEND/GFXIFFS/END.IFF', paletteId: 1, indexDiff: 0 },
  'FRONTEND/SCREENS/END5.DAT': { source: 'FRONTEND/GFXIFFS/END.IFF', paletteId: 1, indexDiff: 0 },
  'FRONTEND/SCREENS/MAP.DAT': { source: 'FRONTEND/GFXIFFS/MAP.IFF', paletteId: 1, indexDiff: 0 },
  'FRONTEND/SCREENS/MENU.DAT': { source: 'FRONTEND/GFXIFFS/MENU.IFF', paletteId: 1, indexDiff: 0 },
  'INTRODAT/BCKGRNDS/COSYROOM.DAT': { source: 'INTRODAT/GFXIFFS/WAKING.IFF', paletteId: 2, indexDiff: 0 },
  'INTRODAT/BCKGRNDS/NIGHTVIL.DAT': { source: 'INTRODAT/GFXIFFS/INTRO.IFF', paletteId: 2, indexDiff: 0 },
  'INTRODAT/BCKGRNDS/VILSCENE.DAT': { source: 'INTRODAT/GFXIFFS/TALIS2.IFF', paletteId: 2, indexDiff: 0 },
  'INTRODAT/BCKGRNDS/BLACK.DAT': { source: 'FRONTEND/GFXIFFS/PRACTICE.IFF', paletteId: 1, indexDiff: 0 },
}

/**
 * Files whose palette is not fixed - the game picks one of the 12 tribe
 * style files' L2CL palette at runtime, matching the currently-selected
 * tribe. There's no "correct" choice outside that runtime context; callers
 * should let the user pick a style file.
 */
export const TRIBE_DEPENDENT_PALETTE_FILES = ['INTERN.DAT', 'MASKS.DAT', 'VLEMMS.DAT']
