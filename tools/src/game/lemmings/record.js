/**
 * Lemming record layout (0x42 bytes; VGA.RKO's `Lemmings` export holds 100 of them).
 *
 * Hand copy of the `Lemming` struct in docs/asm/structs.json (the single source of truth for
 * the assembly side); tools/test/game/lemmings/record.test.js asserts every offset and size
 * here still matches that file.
 */
export const LEMMING_SIZE = 0x42
export const MAX_LEMMINGS = 100

/** Field offsets inside one record (see docs/asm/structs.json `Lemming` for comments). */
export const L = Object.freeze({
  x: 0x00, // -1 = slot free
  y: 0x02,
  dir: 0x04, // +1 right, -1 left
  boxW: 0x06,
  boxH: 0x08,
  drawHandler: 0x0a,
  state: 0x10,
  flags: 0x12,
  frame: 0x14, // byte
  frameLeft: 0x15, // byte
  anim: 0x16, // far pointer: offset word at +16h, segment word at +18h
  hotX: 0x1a,
  hotY: 0x1c,
  fallDist: 0x1e,
  fuse: 0x20,
  vx: 0x22, // walker: "just turned" byte; stunned: loop count byte
  vy: 0x24,
  xDecay: 0x26, // byte
  gravTimer: 0x27, // byte
  scratch28: 0x28, // chain segment while on a chain
  scratch2A: 0x2a, // chain record while on a chain
  scratch2C: 0x2c,
  scratch2E: 0x2e,
  scratch30: 0x30,
  scratch32: 0x32,
  scratch34: 0x34,
  scratch36: 0x36,
  scratch38: 0x38,
})

/** Size in bytes of each field above (word = 2, byte = 1, far = 4). */
export const L_SIZE = Object.freeze({
  ...Object.fromEntries(Object.keys(L).map((k) => [k, 2])),
  frame: 1, frameLeft: 1, xDecay: 1, gravTimer: 1, anim: 4,
})

/** Ability bits in `flags` (+12h). */
export const ABILITY = Object.freeze({
  SLIDER: 0x40, SKATER: 0x80, PARACHUTER: 0x100, ROCK_CLIMBER: 0x200, FLOATER: 0x400,
  BOMBER_FUSE: 0x800, RUNNER: 0x1000, CLIMBER: 0x2000, SWIMMER: 0x4000, BUSY: 0x8000,
})
