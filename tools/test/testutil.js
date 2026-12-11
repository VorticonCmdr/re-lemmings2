import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, extname } from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
// The original game's data files live under game/ (moved out of the repo root).
export const GAME_ROOT = join(REPO_ROOT, 'game/')

/** @returns {Uint8Array} */
export function readAsset(relPath) {
  const buf = readFileSync(join(GAME_ROOT, relPath))
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
}

/**
 * Recursively list files under a repo-relative dir, optionally filtered by
 * extension (case-insensitive, without the dot).
 */
export function listAssets(relDir, ext) {
  const out = []
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      const st = statSync(full)
      if (st.isDirectory()) walk(full)
      else if (!ext || extname(name).slice(1).toLowerCase() === ext.toLowerCase()) out.push(full)
    }
  }
  walk(join(GAME_ROOT, relDir))
  return out.map((p) => p.slice(GAME_ROOT.length))
}
