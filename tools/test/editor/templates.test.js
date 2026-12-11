/** New-level templates are valid on every tribe and size, and the original setup accepts them. */
import { describe, it, expect } from 'vitest'
import { readAsset } from '../testutil.js'
import { parseStyle } from '../../src/lib/style.js'
import { parseLevel, serializeLevel, LEVEL_FILE_SIZE, MAP_SIZES } from '../../src/lib/level.js'
import { validateLevel } from '../../src/lib/levelmodel.js'
import { newLevel } from '../../src/editor/templates.js'
import { makeRecord, levelOf } from '../../src/editor/docstore.js'
import { setupLevel } from '../../src/game/l2/setup.js'
import { readGameFile } from '../game/l2/harness.js'

const STYLE_FILES = ['CLASSIC', 'BEACH', 'CAVEMAN', 'CIRCUS', 'EGYPTIAN', 'HIGHLAND', 'MEDIEVAL', 'OUTDOOR', 'POLAR', 'SHADOW', 'SPACE', 'SPORTS']
const styles = STYLE_FILES.map((n) => parseStyle(readAsset(`STYLES/${n}.DAT`)))
const readModule = (n) => readAsset(`${n}.RKO`)

describe('new-level templates', () => {
  it.each(STYLE_FILES.map((n, i) => [n, i]))('%s: starter on every size is free of errors and round-trips', (_, tribe) => {
    for (let sizeCode = 0; sizeCode < MAP_SIZES.length; sizeCode++) {
      const level = newLevel(styles[tribe], { style: tribe, sizeCode, name: 'Test', template: 'starter' })
      const errors = validateLevel(level, styles[tribe]).filter((p) => p.severity === 'error')
      expect(errors, `size ${sizeCode}`).toEqual([])
      const bytes = serializeLevel(level)
      expect(bytes.length).toBe(LEVEL_FILE_SIZE)
      expect(serializeLevel(parseLevel(bytes))).toEqual(bytes)
    }
  })

  it('the empty template has no objects; the starter has an entrance and an exit', () => {
    const empty = newLevel(styles[0], { style: 0, sizeCode: 3, template: 'empty' })
    expect(empty.objects.every((o) => o.objectId === 0xffff)).toBe(true)
    const starter = newLevel(styles[0], { style: 0, sizeCode: 3, template: 'starter' })
    const types = starter.objects.filter((o) => o.objectId !== 0xffff).map((o) => styles[0].objects[o.objectId].type)
    expect(types.sort()).toEqual([2, 3])
  })

  it('the original level setup accepts a starter level', { timeout: 30000 }, () => {
    const level = newLevel(styles[6], { style: 6, sizeCode: 2, name: 'Setup check', template: 'starter' })
    const bytes = serializeLevel(level)
    const readFile = (p) => (/level060\.dat$/i.test(p.replace(/\\/g, '/')) ? bytes : readGameFile(p))
    expect(() => setupLevel({ readModule, readFile, level: 60, lemmings: 60 })).not.toThrow()
  })

  it('a document record round-trips its level', () => {
    const level = newLevel(styles[1], { style: 1, sizeCode: 4, name: 'Doc', template: 'starter' })
    const rec = makeRecord(level, { slot: 12, origin: 'new' })
    expect(rec).toMatchObject({ name: 'Doc', style: 1, sizeCode: 4, slot: 12, origin: 'new' })
    expect(serializeLevel(levelOf(rec))).toEqual(serializeLevel(level))
    const next = makeRecord(level, { base: rec })
    expect(next.id).toBe(rec.id)
    expect(next.created).toBe(rec.created)
  })
})
