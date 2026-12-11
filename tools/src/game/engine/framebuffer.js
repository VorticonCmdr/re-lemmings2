/**
 * Indexed-color software framebuffer - the direct analog of the original
 * game's VGA Mode 13h back buffer: a palette-index pixel buffer plus a
 * separate, independently mutable palette (the DAC). Rendering a frame
 * means resolving indexes through the *current* palette and blitting to a
 * <canvas> - this is what makes palette effects (fades, color cycling)
 * cheap and faithful later: reprogram the palette table, not the pixel
 * data, exactly like the original (see VGA.RKO's `SetVGACols`/
 * `FadePalette`/`CycleOutline` in docs/lemmings_2_exe_rko_analysis_plan.md).
 *
 * Index 0 has no built-in special meaning on *this* buffer (unlike
 * tools/src/ui/canvas.js's `drawIndexed`, where index 0 always means
 * "transparent/air" for a single sprite/tile image) - this buffer
 * represents the *assembled* screen, where every pixel should end up with
 * a real color. Transparency is a property of a *source* being stamped
 * onto the buffer (see `stampPixels`), not of the buffer itself.
 *
 * See docs/lemmings_2_html_port_plan.md §5 for the design rationale.
 */

export class Framebuffer {
  /**
   * @param {number} width
   * @param {number} height
   */
  constructor(width, height) {
    this.width = width
    this.height = height
    this.pixels = new Uint8Array(width * height)
    /** @type {[number, number, number][]} 256 entries, 8-bit RGB, initially black */
    this.palette = Array.from({ length: 256 }, () => [0, 0, 0])
  }

  /** @param {[number, number, number][]} palette 8-bit-RGB entries (may be fewer than 256, e.g. style.js's 128) */
  setPalette(palette) {
    for (let i = 0; i < palette.length && i < 256; i++) this.palette[i] = palette[i]
  }

  /**
   * Stamps a source pixel block (row-major palette indexes) onto the
   * buffer at (dx, dy), skipping `transparentIndex` (default 0, matching
   * every decoder in tools/src/lib/) rather than drawing it. This is the
   * one shared primitive both terrain-tile drawing (world/terrain.js) and
   * sprite drawing use. Out-of-bounds source pixels are clipped silently
   * (the JS analog of the original's screen-edge clipping, e.g.
   * VGA.RKO's DrawBOBs/DrawSpriteShape).
   *
   * @param {Uint8Array} srcPixels
   * @param {number} srcWidth
   * @param {number} srcHeight
   * @param {number} dx
   * @param {number} dy
   * @param {number} [transparentIndex]
   */
  stampPixels(srcPixels, srcWidth, srcHeight, dx, dy, transparentIndex = 0) {
    const y0 = Math.max(0, -dy)
    const y1 = Math.min(srcHeight, this.height - dy)
    const x0 = Math.max(0, -dx)
    const x1 = Math.min(srcWidth, this.width - dx)
    for (let y = y0; y < y1; y++) {
      const rowBase = (dy + y) * this.width
      const srcRowBase = y * srcWidth
      for (let x = x0; x < x1; x++) {
        const v = srcPixels[srcRowBase + x]
        if (v === transparentIndex) continue
        this.pixels[rowBase + dx + x] = v
      }
    }
  }

  /**
   * Resolves a viewport rectangle through the current palette into a
   * plain `{ width, height, data }` pixel buffer (RGBA, `Uint8ClampedArray`
   * - the same shape a real `ImageData` carries, but built without
   * depending on the `ImageData` global so this is unit-testable under
   * plain Node/Vitest, not just in a browser). Always opaque (alpha 255) -
   * this is the assembled screen, not a transparent sprite; out-of-bounds
   * viewport pixels (camera partially off the level) render as opaque
   * black, matching an unpainted VRAM region rather than showing through
   * to the page.
   *
   * @param {number} viewX
   * @param {number} viewY
   * @param {number} viewW
   * @param {number} viewH
   * @returns {{ width: number, height: number, data: Uint8ClampedArray }}
   */
  toImageData(viewX, viewY, viewW, viewH) {
    const data = new Uint8ClampedArray(viewW * viewH * 4)
    for (let y = 0; y < viewH; y++) {
      const sy = viewY + y
      for (let x = 0; x < viewW; x++) {
        const sx = viewX + x
        const o = (y * viewW + x) * 4
        data[o + 3] = 255
        if (sx < 0 || sx >= this.width || sy < 0 || sy >= this.height) continue
        const idx = this.pixels[sy * this.width + sx]
        const [r, g, b] = this.palette[idx] ?? [255, 0, 255]
        data[o] = r
        data[o + 1] = g
        data[o + 2] = b
      }
    }
    return { width: viewW, height: viewH, data }
  }

  /**
   * Blits a viewport rectangle to a 2D canvas context, upscaled by an
   * integer factor with nearest-neighbor scaling - matches this project's
   * established tools/src/ui/canvas.js convention for pixel art, and the
   * "image-rendering: pixelated" CSS the entry point HTML sets to keep the
   * canvas element itself from ever smoothing on top of this.
   *
   * @param {CanvasRenderingContext2D} ctx
   * @param {number} viewX
   * @param {number} viewY
   * @param {number} viewW
   * @param {number} viewH
   * @param {number} [scale]
   */
  blit(ctx, viewX, viewY, viewW, viewH, scale = 1) {
    const { width, height, data } = this.toImageData(viewX, viewY, viewW, viewH)
    const imageData = new ImageData(data, width, height)
    if (scale === 1) {
      ctx.putImageData(imageData, 0, 0)
      return
    }
    const off = new OffscreenCanvas(viewW, viewH)
    const offCtx = off.getContext('2d')
    offCtx.putImageData(imageData, 0, 0)
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(off, 0, 0, viewW, viewH, 0, 0, viewW * scale, viewH * scale)
  }
}
