/**
 * Asset enumeration via Vite's import.meta.glob, so the inspector doesn't
 * need a hand-maintained file list (level numbering has gaps - e.g.
 * LEVEL908.DAT - so a naive LEVEL001..124 loop would miss files).
 *
 * import.meta.glob requires BOTH the pattern and the options object to be
 * literals at each call site (Vite/esbuild statically analyze the call,
 * not a helper wrapping it) - so every call below is written out in full
 * rather than factored through a function.
 */
function normalize(modules) {
  return Object.entries(modules)
    .map(([path, url]) => ({ path: path.replace(/^\/game\//, ''), url }))
    .sort((a, b) => a.path.localeCompare(b.path))
}

export const STYLE_FILES = normalize(import.meta.glob('/game/STYLES/*.DAT', { query: '?url', import: 'default', eager: true }))
export const LEVEL_FILES = normalize(import.meta.glob('/game/LEVELS/*.DAT', { query: '?url', import: 'default', eager: true }))
export const FRONTEND_IFFS = normalize(import.meta.glob('/game/FRONTEND/GFXIFFS/*.IFF', { query: '?url', import: 'default', eager: true }))
export const INTRODAT_IFFS = normalize(import.meta.glob('/game/INTRODAT/GFXIFFS/*.IFF', { query: '?url', import: 'default', eager: true }))
// VSTYLE.DAT lives at the repo root, not under a GFXIFFS dir, but docs/lemmings_2_sprite_file_format_l2ss.txt
// says it's "same as map.iff" - confirmed structurally (8-section FORM, same shape as the other IFF sprite
// files) - so it belongs in the same browsable list even though its extension/location don't match the glob.
export const VSTYLE_IFF = normalize(import.meta.glob('/game/VSTYLE.DAT', { query: '?url', import: 'default', eager: true }))
export const ALL_IFFS = [...FRONTEND_IFFS, ...INTRODAT_IFFS, ...VSTYLE_IFF]
export const FRONTEND_SCREENS = normalize(import.meta.glob('/game/FRONTEND/SCREENS/*.DAT', { query: '?url', import: 'default', eager: true }))
export const INTRODAT_BACKGROUNDS = normalize(import.meta.glob('/game/INTRODAT/BCKGRNDS/*.DAT', { query: '?url', import: 'default', eager: true }))
// ARK.ANM lives at the repo root with its own from-scratch (not FORM/GSCM/planar) format - see
// tools/src/lib/anm.js. Listed alongside the other bitmap-like screens for browsing convenience even
// though its render path is entirely different.
export const ARK_ANM = normalize(import.meta.glob('/game/ARK.ANM', { query: '?url', import: 'default', eager: true }))
export const ALL_SCREENS = [...FRONTEND_SCREENS, ...INTRODAT_BACKGROUNDS, ...ARK_ANM]
export const FRONTEND_SCRIPTS = normalize(import.meta.glob('/game/FRONTEND/SCRIPTS/*.GAL', { query: '?url', import: 'default', eager: true }))
export const INTRODAT_SCRIPTS = normalize(import.meta.glob('/game/INTRODAT/SCRIPTS/*.GAL', { query: '?url', import: 'default', eager: true }))
export const ALL_SCRIPTS = [...FRONTEND_SCRIPTS, ...INTRODAT_SCRIPTS]

export const VLEMMS_URL = normalize(import.meta.glob('/game/VLEMMS.DAT', { query: '?url', import: 'default', eager: true }))[0]?.url
export const POINTER_URL = normalize(import.meta.glob('/game/POINTER.DAT', { query: '?url', import: 'default', eager: true }))[0]?.url
export const PANEL_URL = normalize(import.meta.glob('/game/PANEL.DAT', { query: '?url', import: 'default', eager: true }))[0]?.url
export const ICONS_URL = normalize(import.meta.glob('/game/ICONS.DAT', { query: '?url', import: 'default', eager: true }))[0]?.url
export const PRACTICE_IFF_URL = normalize(import.meta.glob('/game/FRONTEND/GFXIFFS/PRACTICE.IFF', { query: '?url', import: 'default', eager: true }))[0]?.url
export const ADLIB_BIN_URL = normalize(import.meta.glob('/game/MUSIC/ADLIB.BIN', { query: '?url', import: 'default', eager: true }))[0]?.url
export const SBLAST_VOC_URL = normalize(import.meta.glob('/game/MUSIC/SBLAST.VOC', { query: '?url', import: 'default', eager: true }))[0]?.url
export const BEEP_BIN_URL = normalize(import.meta.glob('/game/MUSIC/BEEP.BIN', { query: '?url', import: 'default', eager: true }))[0]?.url
export const TANDY_BIN_URL = normalize(import.meta.glob('/game/MUSIC/TANDY.BIN', { query: '?url', import: 'default', eager: true }))[0]?.url
export const ROLAND_BIN_URL = normalize(import.meta.glob('/game/MUSIC/ROLAND.BIN', { query: '?url', import: 'default', eager: true }))[0]?.url
export const INTROAD_BIN_URL = normalize(import.meta.glob('/game/MUSIC/INTROAD.BIN', { query: '?url', import: 'default', eager: true }))[0]?.url
export const INTROBP_BIN_URL = normalize(import.meta.glob('/game/MUSIC/INTROBP.BIN', { query: '?url', import: 'default', eager: true }))[0]?.url
export const INTROTY_BIN_URL = normalize(import.meta.glob('/game/MUSIC/INTROTY.BIN', { query: '?url', import: 'default', eager: true }))[0]?.url
export const INTRORL_BIN_URL = normalize(import.meta.glob('/game/MUSIC/INTRORL.BIN', { query: '?url', import: 'default', eager: true }))[0]?.url

export async function fetchBytes(url) {
  const res = await fetch(url)
  const buf = await res.arrayBuffer()
  return new Uint8Array(buf)
}

// docs/lemmings_2_level_file_format.txt Appendix B
export const STYLE_NAMES = ['Classic', 'Beach', 'Cavelems', 'Circus', 'Egyptian', 'Highland', 'Medieval', 'Outdoor', 'Polar', 'Shadow', 'Space', 'Sports']
export const STYLE_FILES_BY_INDEX = ['CLASSIC.DAT', 'BEACH.DAT', 'CAVEMAN.DAT', 'CIRCUS.DAT', 'EGYPTIAN.DAT', 'HIGHLAND.DAT', 'MEDIEVAL.DAT', 'OUTDOOR.DAT', 'POLAR.DAT', 'SHADOW.DAT', 'SPACE.DAT', 'SPORTS.DAT'].map(
  (name) => STYLE_FILES.find((f) => f.path.endsWith(name))
)
