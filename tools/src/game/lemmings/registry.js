/**
 * The registry: LemmStateDispatchTable (PROCESS 0x29A), SkillActivationTable (0x7C15) and the
 * named routines reached with `w.call(name, regs)`, filled by registration from the family
 * files listed in families.js. A world gets it as `createWorld({ registry })`.
 *
 * Each family file exports `register(reg)` and calls
 *   reg.state(n, fn)        fn(w, si)            per-tick handler of state n
 *   reg.activation(n, fn)   fn(w, si, dx) -> CF  SkillActivationTable entry n (DX = old state)
 *   reg.ext(name, fn)       fn(w, regs) -> regs  named routine (original name, register object
 *                                                in, output registers/flags out)
 * Entries nobody registered keep the NotTranscribed behaviour: the world calls
 * `LemmState_<n>` / `Activate_<n>` / `<name>` through `w.ext`, which throws unless a test
 * stubbed it.
 *
 * Registration checks the plan in families.js: a family may only register the states and
 * activations planned for it, and not a routine name planned for another family; registering
 * anything twice throws.
 */
import { FAMILIES } from './families.js'

export class RegistryError extends Error {}

/**
 * @typedef {object} Registrar
 * @property {(n: number, fn: Function) => void} state
 * @property {(n: number, fn: Function) => void} activation
 * @property {(name: string, fn: Function) => void} ext
 */

/** Builds a registry from `families` (default: all of families.js). */
export function buildRegistry(families = FAMILIES) {
  const routineOwner = new Map()
  for (const f of FAMILIES) for (const r of f.routines ?? []) routineOwner.set(r, f.name)
  const registry = {
    states: new Map(),
    activations: new Map(),
    routines: new Map(),
    /** who registered what: 'state:<n>' / 'activation:<n>' / 'ext:<name>' -> family name */
    owner: new Map(),
    families: families.map((f) => f.name),
  }
  for (const fam of families) {
    const allowedStates = new Set(fam.states ?? [])
    const allowedActs = new Set(fam.activations ?? [])
    const claim = (key) => {
      const prev = registry.owner.get(key)
      if (prev) throw new RegistryError(`${key} registered twice (by ${prev} and ${fam.name})`)
      registry.owner.set(key, fam.name)
    }
    const checkFn = (key, fn) => { if (typeof fn !== 'function') throw new RegistryError(`${fam.name}: ${key} is not a function`) }
    /** @type {Registrar} */
    const reg = {
      family: fam.name,
      state(n, fn) {
        const key = `state:${n}`
        checkFn(key, fn)
        if (!allowedStates.has(n)) throw new RegistryError(`${fam.name} registers ${key}, which is not in its plan (families.js)`)
        claim(key)
        registry.states.set(n, fn)
      },
      activation(n, fn) {
        const key = `activation:${n}`
        checkFn(key, fn)
        if (!allowedActs.has(n)) throw new RegistryError(`${fam.name} registers ${key}, which is not in its plan (families.js)`)
        claim(key)
        registry.activations.set(n, fn)
      },
      ext(name, fn) {
        const key = `ext:${name}`
        checkFn(key, fn)
        const planned = routineOwner.get(name)
        if (planned && planned !== fam.name) throw new RegistryError(`${fam.name} registers ${name}, which is planned for ${planned} (families.js)`)
        claim(key)
        registry.routines.set(name, fn)
      },
    }
    fam.module.register(reg)
  }
  return registry
}

let cached = null
/** The registry of all families (built once). */
export function getRegistry() {
  cached ??= buildRegistry()
  return cached
}
