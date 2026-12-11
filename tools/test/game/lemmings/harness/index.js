/**
 * Shared differential-test harness for tools/src/game/lemmings (see README.md there,
 * "How to add a state").
 */
export { setup, STD_STUBS, activationStub, stateStub, SHARED_SEG, DISPATCH_TABLE, ACTIVATION_TABLE, STATE_COUNT } from './machine.js'
export {
  makeRng, seedOf, fillTerrain, pickPos, sanePos, randomLemming, makeLemming, spawnLemming, fillAnimations, randomGlobals,
  randomLevel, realisticScene, realisticTick, sanitizeChains, sanitizeGlobals, sanitizeCells, sanitizeObjectRoles, randomBlockerMap, randomChains, randomObjSlots, randomRopes, randomSplashes, randomCursor, randomScene,
} from './gen.js'
export { compareRoutine, expectOutcomes, expectCoverage } from './compare.js'
export { parseAsm, codeOffset, routineBody, insnText, labelAt } from './asm.js'
export { makeSymbolizer, loadStructs, fieldName } from './symbols.js'
