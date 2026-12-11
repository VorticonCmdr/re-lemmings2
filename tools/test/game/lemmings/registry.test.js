// The family plan (families.js) and the registry built from it are consistent with the
// original tables: every state / activation planned exactly once, shared handlers kept together.
import { describe, it, expect } from 'vitest'
import { FAMILIES } from '../../../src/game/lemmings/families.js'
import { buildRegistry, getRegistry, RegistryError } from '../../../src/game/lemmings/registry.js'
import { setup, STATE_COUNT, parseAsm } from './harness/index.js'

describe('lemming registry', () => {
  const h = setup()
  const reg = getRegistry()

  for (const [what, table, of] of [['states', 'LemmStateDispatchTable', h.handlerOf], ['activations', 'SkillActivationTable', h.activationOf]]) {
    it(`every ${table} entry is planned by exactly one family, shared routines in one family`, () => {
      const owner = new Map()
      for (const f of FAMILIES) {
        for (const n of f[what]) {
          expect(owner.has(n), `${what} ${n}: ${owner.get(n)} and ${f.name}`).toBe(false)
          owner.set(n, f.name)
        }
      }
      expect([...owner.keys()].sort((a, b) => a - b)).toEqual([...Array(STATE_COUNT).keys()])
      const famOfRoutine = new Map()
      for (let n = 0; n < STATE_COUNT; n++) {
        const r = of(n)
        if (famOfRoutine.has(r)) expect(owner.get(n), `${what} ${n} shares routine ${r.toString(16)}`).toBe(famOfRoutine.get(r))
        else famOfRoutine.set(r, owner.get(n))
      }
    })

    it(`registered ${what}: all entries sharing an original routine share one JS function`, () => {
      const map = reg[what]
      const fnOf = new Map()
      for (let n = 0; n < STATE_COUNT; n++) {
        const r = of(n)
        if (!fnOf.has(r)) fnOf.set(r, map.get(n))
        expect(map.get(n), `${what} ${n} vs. other entries of routine ${r.toString(16)}`).toBe(fnOf.get(r))
      }
    })
  }

  it('planned routine names are unique and name real routines', () => {
    const procLabels = parseAsm('PROCESS.asm').labelOff
    const l2Labels = parseAsm('L2.asm').labelOff
    const seen = new Map()
    for (const f of FAMILIES) {
      for (const r of f.routines) {
        expect(seen.has(r), `${r}: ${seen.get(r)} and ${f.name}`).toBe(false)
        seen.set(r, f.name)
        expect(procLabels.has(r) || l2Labels.has(r), `${r} is a PROCESS or L2 label`).toBe(true)
      }
    }
  })

  it('registration enforces the plan', () => {
    const fam = (name, register, plan = {}) => ({ name, module: { register }, states: [], activations: [], routines: [], ...plan })
    expect(() => buildRegistry([fam('x', (r) => r.state(3, () => {}))])).toThrow(RegistryError)
    expect(() => buildRegistry([fam('x', (r) => r.ext('CheckLemmingTerrainTriggers', () => {}))])).toThrow(/planned for hubs/)
    expect(() => buildRegistry([fam('x', (r) => { r.state(3, () => {}); r.state(3, () => {}) }, { states: [3] })])).toThrow(/twice/)
    const ok = buildRegistry([fam('x', (r) => { r.state(3, () => {}); r.ext('SomethingNew', () => {}) }, { states: [3] })])
    expect(ok.owner.get('state:3')).toBe('x')
  })
})
