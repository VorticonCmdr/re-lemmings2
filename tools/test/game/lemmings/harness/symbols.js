/**
 * Symbolic names for shared-segment offsets (memory-diff reports): the module shared chunks'
 * own names (asm/*.shared.asm), the struct layouts in docs/asm/structs*.json for regions the
 * asm only declares as bytes (ChainBase), and a walk of the live ObjList records.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT } from '../../../testutil.js'
import { BIND_ORDER } from '../../../../src/game/lemmings/world.js'
import { sharedNames } from './asm.js'

const TYPE_SIZE = { byte: 1, word: 2, far: 4, dword: 4 }
let structs = null

/** All structs of docs/asm/structs*.json: name -> {size, fields: [{name, off, size}]} */
export function loadStructs() {
  if (structs) return structs
  structs = {}
  const dir = join(REPO_ROOT, 'docs/asm')
  for (const f of readdirSync(dir).filter((n) => /^structs.*\.json$/.test(n))) {
    for (const [name, s] of Object.entries(JSON.parse(readFileSync(join(dir, f), 'utf8')).structs)) {
      const fields = s.fields.map((fl) => ({
        name: fl.name,
        off: parseInt(fl.offset, 16),
        size: fl.type === 'bytes' ? Number(fl.size ?? fl.count ?? fl.length ?? 1) : (TYPE_SIZE[fl.type] ?? 2) * Number(fl.count ?? 1),
      }))
      structs[name] = { size: parseInt(s.size, 16), fields }
    }
  }
  return structs
}

/** `field` / `field+n` for a byte offset inside a struct (or `+n` if no field covers it). */
export function fieldName(structName, rel) {
  const s = loadStructs()[structName]
  for (const f of s.fields) if (rel >= f.off && rel < f.off + Math.max(1, f.size)) return rel === f.off ? f.name : `${f.name}+${rel - f.off}`
  return `+${rel.toString(16)}h`
}

/**
 * @param {object} layout  computeLayout() result (bases, at)
 * @param {(off:number) => number} rd16  reads the live shared segment (for ObjList)
 */
export function makeSymbolizer(layout, rd16) {
  const names = new Array(0x10000)
  for (const m of BIND_ORDER) {
    const base = layout.bases[m]
    const next = BIND_ORDER[BIND_ORDER.indexOf(m) + 1]
    const size = (next ? layout.bases[next] : 0x10000) - base
    const n = sharedNames(m, size)
    for (let i = 0; i < size; i++) if (n[i] !== undefined) names[(base + i) & 0xffff] = n[i]
  }
  // ChainBase (L2 shared, declared as bytes): 5 x ProcChain (146h), 9 ProcChainSeg each at +38h
  const { at } = layout
  for (let c = 0; c < 5; c++) {
    const cb = at.ChainBase + c * 0x146
    for (let r = 0; r < 0x146; r++) {
      let nm
      if (r >= 0x38) {
        const k = Math.floor((r - 0x38) / 0x1e)
        nm = k < 9 ? `ChainBase[${c}].segs[${k}].${fieldName('ProcChainSeg', (r - 0x38) % 0x1e)}` : `ChainBase[${c}]+${r.toString(16)}h`
      } else nm = `ChainBase[${c}].${fieldName('ProcChain', r)}`
      names[(cb + r) & 0xffff] = nm
    }
  }
  return (off) => {
    off &= 0xffff
    // live ObjList records: LevelObj header, then 8-byte ObjectPiece parts
    if (at.ObjList !== undefined && off >= at.ObjList && off < rd16(at.pObjList) && off < at.ObjList + 0x1000) {
      let p = at.ObjList
      for (let k = 0; k < 200 && p < rd16(at.pObjList); k++) {
        const size = rd16(p + 2)
        if (size < 0x16) break
        if (off < p + size) {
          const rel = off - p
          if (rel < 0x16) return `ObjList#${k}(${(p).toString(16)}).${fieldName('LevelObj', rel)}`
          return `ObjList#${k}(${(p).toString(16)}).parts[${(rel - 0x16) >> 3}].${fieldName('ObjectPiece', (rel - 0x16) & 7)}`
        }
        p += size
      }
    }
    return names[off] ?? `shared+${off.toString(16)}h`
  }
}
