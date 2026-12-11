/**
 * Asset enumeration from the game files in use (gamesource.js), so the inspector doesn't need a
 * hand-maintained file list (level numbering has gaps - e.g. LEVEL908.DAT - so a naive
 * LEVEL001..124 loop would miss files). Entries are { path, url } where `url` is the
 * game-relative path, resolved by fetchBytes.
 */
import { initGameSource, gamePaths, readGameFile, gameKey } from './gamesource.js'

/** paths matching `re` (tested on the game-relative path, case-insensitive), as {path, url} - `url` is the path too: fetchBytes resolves it */
const pick = (paths, re) => paths.filter((p) => re.test(p)).map((p) => ({ path: p, url: p }))
const one = (paths, name) => paths.find((p) => gameKey(p) === gameKey(name))

export let STYLE_FILES = []
export let LEVEL_FILES = []
export let FRONTEND_IFFS = []
export let INTRODAT_IFFS = []
// VSTYLE.DAT lives at the game root, not under a GFXIFFS dir, but docs/lemmings_2_sprite_file_format_l2ss.txt
// says it's "same as map.iff" - confirmed structurally (8-section FORM, same shape as the other IFF sprite
// files) - so it belongs in the same browsable list even though its extension/location don't match.
export let VSTYLE_IFF = []
export let ALL_IFFS = []
export let FRONTEND_SCREENS = []
export let INTRODAT_BACKGROUNDS = []
// ARK.ANM lives at the game root with its own from-scratch (not FORM/GSCM/planar) format - see
// tools/src/lib/anm.js. Listed alongside the other bitmap-like screens for browsing convenience even
// though its render path is entirely different.
export let ARK_ANM = []
export let ALL_SCREENS = []
export let FRONTEND_SCRIPTS = []
export let INTRODAT_SCRIPTS = []
export let ALL_SCRIPTS = []

// single files: their game-relative paths (undefined when the game has no such file)
export let VLEMMS_URL, POINTER_URL, PANEL_URL, ICONS_URL, PRACTICE_IFF_URL
export let ADLIB_BIN_URL, SBLAST_VOC_URL, BEEP_BIN_URL, TANDY_BIN_URL, ROLAND_BIN_URL
export let INTROAD_BIN_URL, INTROBP_BIN_URL, INTROTY_BIN_URL, INTRORL_BIN_URL
export let STYLE_FILES_BY_INDEX = []

/**
 * Builds the lists from the game files in use (gamesource.js: loaded by the user, else the
 * repository's game/ folder). Await once before using any export.
 */
export async function loadManifest() {
  await initGameSource()
  const paths = gamePaths()
  STYLE_FILES = pick(paths, /^STYLES\/[^/]+\.DAT$/i)
  LEVEL_FILES = pick(paths, /^LEVELS\/[^/]+\.DAT$/i)
  FRONTEND_IFFS = pick(paths, /^FRONTEND\/GFXIFFS\/[^/]+\.IFF$/i)
  INTRODAT_IFFS = pick(paths, /^INTRODAT\/GFXIFFS\/[^/]+\.IFF$/i)
  VSTYLE_IFF = pick(paths, /^VSTYLE\.DAT$/i)
  ALL_IFFS = [...FRONTEND_IFFS, ...INTRODAT_IFFS, ...VSTYLE_IFF]
  FRONTEND_SCREENS = pick(paths, /^FRONTEND\/SCREENS\/[^/]+\.DAT$/i)
  INTRODAT_BACKGROUNDS = pick(paths, /^INTRODAT\/BCKGRNDS\/[^/]+\.DAT$/i)
  ARK_ANM = pick(paths, /^ARK\.ANM$/i)
  ALL_SCREENS = [...FRONTEND_SCREENS, ...INTRODAT_BACKGROUNDS, ...ARK_ANM]
  FRONTEND_SCRIPTS = pick(paths, /^FRONTEND\/SCRIPTS\/[^/]+\.GAL$/i)
  INTRODAT_SCRIPTS = pick(paths, /^INTRODAT\/SCRIPTS\/[^/]+\.GAL$/i)
  ALL_SCRIPTS = [...FRONTEND_SCRIPTS, ...INTRODAT_SCRIPTS]
  VLEMMS_URL = one(paths, 'VLEMMS.DAT')
  POINTER_URL = one(paths, 'POINTER.DAT')
  PANEL_URL = one(paths, 'PANEL.DAT')
  ICONS_URL = one(paths, 'ICONS.DAT')
  PRACTICE_IFF_URL = one(paths, 'FRONTEND/GFXIFFS/PRACTICE.IFF')
  ADLIB_BIN_URL = one(paths, 'MUSIC/ADLIB.BIN')
  SBLAST_VOC_URL = one(paths, 'MUSIC/SBLAST.VOC')
  BEEP_BIN_URL = one(paths, 'MUSIC/BEEP.BIN')
  TANDY_BIN_URL = one(paths, 'MUSIC/TANDY.BIN')
  ROLAND_BIN_URL = one(paths, 'MUSIC/ROLAND.BIN')
  INTROAD_BIN_URL = one(paths, 'MUSIC/INTROAD.BIN')
  INTROBP_BIN_URL = one(paths, 'MUSIC/INTROBP.BIN')
  INTROTY_BIN_URL = one(paths, 'MUSIC/INTROTY.BIN')
  INTRORL_BIN_URL = one(paths, 'MUSIC/INTRORL.BIN')
  STYLE_FILES_BY_INDEX = ['CLASSIC.DAT', 'BEACH.DAT', 'CAVEMAN.DAT', 'CIRCUS.DAT', 'EGYPTIAN.DAT', 'HIGHLAND.DAT', 'MEDIEVAL.DAT', 'OUTDOOR.DAT', 'POLAR.DAT', 'SHADOW.DAT', 'SPACE.DAT', 'SPORTS.DAT'].map(
    (name) => STYLE_FILES.find((f) => f.path.toUpperCase().endsWith(name))
  )
}

/** a game file's bytes by game-relative path (the `url` of the entries above) */
export async function fetchBytes(path) {
  if (!path) throw new Error('game file not available')
  const b = await readGameFile(path)
  if (!b) throw new Error(`game file not found: ${path}`)
  return b
}

// docs/lemmings_2_level_file_format.txt Appendix B
export const STYLE_NAMES = ['Classic', 'Beach', 'Cavelems', 'Circus', 'Egyptian', 'Highland', 'Medieval', 'Outdoor', 'Polar', 'Shadow', 'Space', 'Sports']
