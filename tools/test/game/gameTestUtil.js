import { readAsset } from '../testutil.js'
import { parseLevel } from '../../src/lib/level.js'
import { parseStyle } from '../../src/lib/style.js'

// docs/lemmings_2_level_file_format.txt Appendix B - same order as
// tools/src/ui/manifest.js's STYLE_FILES_BY_INDEX, duplicated here rather
// than imported since tools/test/ never depends on tools/src/ui/ (import.meta.glob
// is a Vite/UI-loading concern, not something the data-layer tests need).
const STYLE_FILENAME_BY_INDEX = ['CLASSIC.DAT', 'BEACH.DAT', 'CAVEMAN.DAT', 'CIRCUS.DAT', 'EGYPTIAN.DAT', 'HIGHLAND.DAT', 'MEDIEVAL.DAT', 'OUTDOOR.DAT', 'POLAR.DAT', 'SHADOW.DAT', 'SPACE.DAT', 'SPORTS.DAT']

/** Loads a real level + its real style, parsed, ready for terrain/objects tests. */
export function loadLevelAndStyle(levelPath) {
  const level = parseLevel(readAsset(levelPath))
  const style = parseStyle(readAsset(`STYLES/${STYLE_FILENAME_BY_INDEX[level.style]}`))
  return { level, style }
}
