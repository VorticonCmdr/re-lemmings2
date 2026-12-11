/**
 * compareRoutine: run one original routine and its JS transcription on identical random
 * inputs, case after case, and fail on the first difference (memory, register outputs,
 * ext-call sequence), naming the differing byte symbolically.
 */
import { expect } from 'vitest'
import { L } from '../../../../src/game/lemmings/record.js'
import { makeRng, seedOf, randomScene, realisticScene, pickPos, makeLemming, fillAnimations } from './gen.js'
import { routineBody, insnText, labelAt, parseAsm } from './asm.js'

const hex = (v) => (typeof v === 'number' ? v.toString(16) : String(v))

/**
 * @param {object} h  setup()
 * @param {object} o
 * @param {string|number} o.routine   PROCESS label or code offset (or ['MODULE', off])
 * @param {(w, regs, ctx) => object|undefined} o.js   the transcription; returns outputs ({cf, ax, ...})
 * @param {(ctx) => object} [o.setup]  writes the case into the emulator's memory (generators) and
 *   returns the input registers. Default: one lemming in o.state (makeLemming) -> {si}.
 * @param {number} [o.state]          state for the default setup
 * @param {number} [o.cases=1000]
 * @param {number} [o.seed]           default: hash of the routine name
 * @param {number} [o.sceneEvery=250] cases per scene (randomScene: terrain, level, chains, ...)
 * @param {object} [o.scene]          options for randomScene
 * @param {boolean} [o.realistic]     scenes the game can produce (gen.js realisticScene) and
 *   animations with at least one frame - for multi-tick runs
 * @param {string[]} [o.outputs]      registers/flags compared between emulator and JS result
 * @param {string[]} [o.preserve]     registers that must be unchanged by the original
 * @param {object} [o.stubs]          extra/overridden stubs (machine.js stubSet)
 * @param {boolean} [o.stubStates]    stub unregistered state handlers (multi-state runs)
 * @param {boolean} [o.far]           call far (default for ['MODULE', off] outside PROCESS)
 * @param {boolean} [o.abandons]      the routine may drop its caller's frame (`pop ax` + jmp):
 *   the JS result's `abandoned` must say whether it did
 * @param {(ctx, out) => string} [o.outcome]  histogram key; default: the lemming's state (hex)
 *   or 'removed'
 * @returns {{outcomes: Map<string, number>, cases: number, executed: Set<number>, routine: number}}
 */
export function compareRoutine(h, o) {
  const module = Array.isArray(o.routine) ? o.routine[0] : 'PROCESS'
  const off = Array.isArray(o.routine) ? o.routine[1] : h.procOffset(o.routine)
  const name = typeof o.routine === 'string' ? o.routine : (labelAt(parseAsm(`${module}.asm`), off) ?? hex(off))
  const rng = makeRng(o.seed ?? seedOf(name))
  const cases = o.cases ?? 1000
  const sceneEvery = o.sceneEvery ?? 250
  const outputs = o.outputs ?? []
  const preserve = o.preserve ?? []
  const setupCase = o.setup ?? ((ctx) => {
    const { x, y } = pickPos(ctx.rng, ctx.terrain)
    return { si: makeLemming(h, ctx.rng, ctx.rng.int(100), { state: o.state, x, y }) }
  })
  const outcomeOf = o.outcome ?? ((ctx) => {
    const si = ctx.regs.si
    if (si === undefined) return 'done'
    return h.world.rd16(si + L.x) === 0xffff ? 'removed' : hex(h.world.rd16(si + L.state))
  })
  // never stub the routine under test itself (e.g. the Activate_<n> stub of an activation being tested)
  const stubs = h.stubSet({ stubs: o.stubs, stubStates: o.stubStates, exclude: [name] })
  if (module === 'PROCESS') for (const n of Object.keys(stubs)) if (h.stubTarget(n).off === off) delete stubs[n]
  const uninstall = h.installStubs(stubs)
  const outcomes = new Map()
  h.cpu.flushCache() // the decode cache doubles as the executed-instruction record
  const ctx = { h, rng, case: 0, scene: null, terrain: null, regs: null }
  try {
    if (o.realistic) fillAnimations(h, rng, 24, 1)
    else fillAnimations(h, rng)
    for (let i = 0; i < cases; i++) {
      if (i % sceneEvery === 0) {
        ctx.scene = (o.realistic ? realisticScene : randomScene)(h, rng, o.scene)
        ctx.terrain = ctx.scene.terrain
      }
      ctx.case = i
      const regs = setupCase(ctx)
      ctx.regs = regs
      h.sync()
      let cpu
      let abandoned = 0
      if (o.abandons) ({ cpu, abandoned } = h.callEmuAbandoning(off, regs))
      else cpu = h.callEmu(module === 'PROCESS' ? off : [module, off], regs, o.far)
      const out = o.js(h.world, { ...regs }, ctx) ?? {}
      if (o.abandons) expect(out.abandoned ? 1 : 0, `abandons its caller - ${name} case ${i}`).toBe(abandoned ? 1 : 0)
      const where = () => `${name} case ${i} (seed ${hex(o.seed ?? seedOf(name))}) regs ${JSON.stringify(Object.fromEntries(Object.entries(regs).map(([k, v]) => [k, hex(v)])))}${o.context ? ' ' + o.context(ctx) : ''}`
      const diffs = h.diffs(6)
      if (diffs.length) {
        const d = diffs.map((x) => `${x.where} ${x.name} [${x.off.toString(16)}]: emu=${hex(x.emu)} js=${hex(x.js)}`).join('\n  ')
        throw new Error(`memory differs - ${where()}\n  ${d}\n  calls emu: ${h.calls().emu.join(' | ')}\n  calls js:  ${h.calls().js.join(' | ')}`)
      }
      const c = h.calls()
      expect(c.js, `ext calls - ${where()}`).toEqual(c.emu)
      for (const r of outputs) expect(hex(out[r]), `output ${r} - ${where()}`).toBe(hex(cpu[r]))
      for (const r of preserve) expect(hex(cpu[r]), `preserved ${r} - ${where()}`).toBe(hex(regs[r]))
      const k = outcomeOf(ctx, out)
      outcomes.set(k, (outcomes.get(k) ?? 0) + 1)
    }
  } finally {
    uninstall()
  }
  const executed = new Set()
  for (const key of h.cpu.cache.keys()) if (Math.floor(key / 0x10000) === h.procSeg) executed.add(key & 0xffff)
  return { outcomes, cases, executed, routine: off, name }
}

/** Asserts every outcome key was reached at least `min` times; prints the histogram on failure. */
export function expectOutcomes(res, keys, min = 1) {
  const hist = [...res.outcomes].map(([k, n]) => `${k}:${n}`).join(' ')
  for (const k of keys) expect(res.outcomes.get(String(k)) ?? 0, `${res.name}: outcome ${k} reached (histogram ${hist})`).toBeGreaterThanOrEqual(min)
}

/**
 * Asserts that the original executed every instruction of the routine body (routineBody:
 * flow from the entry, not following calls) - i.e. every branch direction was taken - except
 * the offsets in `allowMissed` (unreachable code, documented why in the test). `also` adds the
 * bodies of further entry points (shared tails, local helpers) to the check.
 */
export function expectCoverage(res, { allowMissed = [], also = [] } = {}) {
  const body = new Set(routineBody('PROCESS', res.routine))
  for (const e of also) for (const x of routineBody('PROCESS', e)) body.add(x)
  const missed = [...body].filter((x) => !res.executed.has(x) && !allowMissed.includes(x))
  expect(missed.map((x) => insnText('PROCESS', x)), `${res.name}: instructions never executed`).toEqual([])
}
