/**
 * Game assets the editor draws with: tribe styles (parsed once), the game's own font (FONT.DAT,
 * for the live level-name preview) and the panel's skill icons (ICONS.DAT). All read through
 * ui/gamesource.js, so a loaded game ZIP works like the repository's game/ folder.
 */
import { parseStyle } from '../lib/style.js'
import { parseForm } from '../lib/iff.js'
import { gscmDecompress } from '../lib/gscm.js'
import { readIffPalette } from '../lib/palette.js'
import { planarToLinear } from '../lib/planar.js'
import { parseIcons } from '../lib/raw.js'
import { readGameFile } from '../ui/gamesource.js'

export const STYLE_FILE_NAMES = ['CLASSIC', 'BEACH', 'CAVEMAN', 'CIRCUS', 'EGYPTIAN', 'HIGHLAND', 'MEDIEVAL', 'OUTDOOR', 'POLAR', 'SHADOW', 'SPACE', 'SPORTS']
export const stylePath = (i) => `STYLES/${STYLE_FILE_NAMES[i]}.DAT`

const styles = new Map()
/** the parsed style of tribe `i` (cached) */
export function loadStyle(i) {
  if (!styles.has(i)) {
    const p = readGameFile(stylePath(i)).then((b) => {
      if (!b) throw new Error(`${stylePath(i)} is missing from the game files`)
      return parseStyle(b)
    })
    p.catch(() => styles.delete(i))
    styles.set(i, p)
  }
  return styles.get(i)
}

/** RGBA ImageData per tile of a style, index 0 transparent (cached on the style) */
export function tileImages(style) {
  if (style._tileImages) return style._tileImages
  const pal = style.palette
  style._tileImages = style.tiles.map((t) => {
    const img = new ImageData(16, 8)
    const d = img.data
    for (let i = 0; i < 128; i++) {
      const v = t.pixels[i]
      if (!v) continue
      const c = pal[v] ?? [0, 0, 0] // beyond the 128-entry style palette: black, as on the VGA DAC
      d[i * 4] = c[0]; d[i * 4 + 1] = c[1]; d[i * 4 + 2] = c[2]; d[i * 4 + 3] = 255
    }
    return img
  })
  style._tileBlank = style.tiles.map((t) => !t.pixels.some((v) => v))
  return style._tileImages
}

/** true when a tile has no pixels (draws nothing, solid nowhere) */
export const tileIsBlank = (style, id) => { tileImages(style); return style._tileBlank[id] ?? true }

// ------------------------------------------------------------------------------------- font

let fontP = null
/**
 * The game font: FONT.DAT is 102 independent planar 16x11 glyphs, glyph n = character 0x20 + n
 * (glyph 0 is the space, 'z' is glyph 90), coloured with PRACTICE.IFF's palette 1.
 * @returns {Promise<{glyphs: {pixels: Uint8Array, width: number}[], palette, height: 11}>}
 */
export function loadFont() {
  fontP ??= (async () => {
    const [fb, pb] = await Promise.all([readGameFile('FONT.DAT'), readGameFile('FRONTEND/GFXIFFS/PRACTICE.IFF')])
    if (!fb || !pb) throw new Error('FONT.DAT or PRACTICE.IFF missing')
    const palette = readIffPalette(parseForm(gscmDecompress(pb)).sections, 1)
    const glyphs = []
    for (let g = 0; g < 102; g++) {
      const pixels = planarToLinear(fb.subarray(g * 176, (g + 1) * 176), 16, 11)
      let w = 0
      for (let y = 0; y < 11; y++) for (let x = 0; x < 16; x++) if (pixels[y * 16 + x] && x + 1 > w) w = x + 1
      glyphs.push({ pixels, width: w })
    }
    return { glyphs, palette, height: 11 }
  })()
  return fontP
}

/**
 * Draws text in the game font onto a new canvas (1:1 pixels; scale with CSS). Characters the
 * font lacks are drawn as a red box so the preview shows exactly what the game cannot draw.
 */
export function renderGameText(font, text, { space = 6, gap = 0, pad = 2 } = {}) {
  const chars = [...text]
  const widthOf = (ch) => {
    const code = ch.charCodeAt(0)
    if (ch === ' ') return space
    const g = font.glyphs[code - 0x20]
    return g && g.width ? g.width + gap : 8
  }
  const w = Math.max(1, chars.reduce((s, ch) => s + widthOf(ch), 0) + pad * 2)
  const hgt = font.height + pad * 2
  const c = document.createElement('canvas')
  c.width = w
  c.height = hgt
  const g = c.getContext('2d')
  const img = g.createImageData(w, hgt)
  let x = pad
  for (const ch of chars) {
    const code = ch.charCodeAt(0)
    const glyph = font.glyphs[code - 0x20]
    if (ch !== ' ' && (!glyph || !glyph.width)) {
      for (let y = 1; y < 10; y++) for (let xx = 0; xx < 7; xx++) {
        if (y > 1 && y < 9 && xx > 0 && xx < 6) continue
        const o = ((pad + y) * w + x + xx) * 4
        img.data[o] = 255; img.data[o + 1] = 90; img.data[o + 2] = 90; img.data[o + 3] = 255
      }
    } else if (glyph) {
      for (let y = 0; y < 11; y++) for (let xx = 0; xx < glyph.width; xx++) {
        const v = glyph.pixels[y * 16 + xx]
        if (!v) continue
        const col = font.palette[v] ?? [255, 0, 255]
        const o = ((pad + y) * w + x + xx) * 4
        img.data[o] = col[0]; img.data[o + 1] = col[1]; img.data[o + 2] = col[2]; img.data[o + 3] = 255
      }
    }
    x += widthOf(ch)
  }
  g.putImageData(img, 0, 0)
  return c
}

// ------------------------------------------------------------------------------- skill icons

let iconsP = null
/** the panel's skill icons (ICONS.DAT frames, PRACTICE.IFF palette 1 at 0x80+), as canvases; null if unavailable */
export function loadSkillIcons() {
  iconsP ??= (async () => {
    try {
      const [ib, pb] = await Promise.all([readGameFile('ICONS.DAT'), readGameFile('FRONTEND/GFXIFFS/PRACTICE.IFF')])
      if (!ib || !pb) return null
      const palette = readIffPalette(parseForm(gscmDecompress(pb)).sections, 1)
      return parseIcons(ib).map((f) => {
        const c = document.createElement('canvas')
        c.width = Math.max(1, f.width)
        c.height = Math.max(1, f.height)
        const g = c.getContext('2d')
        const img = g.createImageData(c.width, c.height)
        for (let i = 0; i < f.width * f.height; i++) {
          const v = f.pixels[i]
          if (!v) continue
          const col = palette[v - 0x80] ?? palette[v] ?? [255, 0, 255]
          img.data[i * 4] = col[0]; img.data[i * 4 + 1] = col[1]; img.data[i * 4 + 2] = col[2]; img.data[i * 4 + 3] = 255
        }
        g.putImageData(img, 0, 0)
        return c
      })
    } catch { return null }
  })()
  return iconsP
}
