import { describe, it, expect } from 'vitest'
import { History, COALESCE_MS } from '../../src/editor/history.js'
import { createEmptyLevel, resizeLevel } from '../../src/lib/levelmodel.js'
import { makeCell } from '../../src/lib/level.js'

function setup() {
  let t = 1000
  const doc = { level: createEmptyLevel({ sizeCode: 3 }) }
  const hist = new History(doc, { now: () => t })
  return { doc, hist, tick: (ms) => { t += ms } }
}

describe('History', () => {
  it('one transaction is one step; undo/redo restore exactly', () => {
    const { doc, hist } = setup()
    const before = doc.level.terrain.slice()
    hist.begin('Stamp')
    for (let i = 0; i < 10; i++) hist.setCell(i, makeCell(0, 5))
    hist.setCell(3, makeCell(0, 7)) // same cell twice: first before, last after
    hist.commit()
    expect(hist.past.length).toBe(1)
    expect(doc.level.terrain[3].tile).toBe(7)
    hist.undo()
    expect(doc.level.terrain).toEqual(before)
    hist.redo()
    expect(doc.level.terrain[3].tile).toBe(7)
    expect(doc.level.terrain[9].tile).toBe(5)
  })

  it('a no-op step is dropped; a new commit clears the redo stack', () => {
    const { doc, hist } = setup()
    expect(hist.run('Nothing', () => hist.setCell(0, doc.level.terrain[0]))).toBeNull()
    hist.run('A', () => hist.setField('name', 'A'))
    hist.run('B', () => hist.setField('name', 'B'))
    hist.undo()
    expect(hist.canRedo).toBe(true)
    hist.run('C', () => hist.setField('name', 'C'))
    expect(hist.canRedo).toBe(false)
    expect(hist.entries().map((e) => e.label)).toEqual(['A', 'C'])
  })

  it('coalesces steps with the same key within the window, not after it', () => {
    const { doc, hist, tick } = setup()
    hist.run('Rename', () => hist.setField('name', 'X'), { coalesce: 'name' })
    tick(200)
    hist.run('Rename', () => hist.setField('name', 'XY'), { coalesce: 'name' })
    expect(hist.past.length).toBe(1)
    tick(COALESCE_MS + 1)
    hist.run('Rename', () => hist.setField('name', 'XYZ'), { coalesce: 'name' })
    expect(hist.past.length).toBe(2)
    hist.undo(); hist.undo()
    expect(doc.level.name).toBe('New level')
  })

  it('cancel restores the open step; a throwing run is cancelled', () => {
    const { doc, hist } = setup()
    hist.begin('Drag')
    hist.setCell(5, makeCell(0, 9))
    hist.cancel()
    expect(doc.level.terrain[5].tile).toBe(0)
    expect(() => hist.run('Bad', () => { hist.setCell(6, makeCell(0, 9)); throw new Error('x') })).toThrow()
    expect(doc.level.terrain[6].tile).toBe(0)
    expect(hist.past.length).toBe(0)
  })

  it('a whole-level replacement (resize) undoes to the same object', () => {
    const { doc, hist } = setup()
    const original = doc.level
    hist.run('Resize', () => { hist.setLevel(resizeLevel(original, 0)); hist.setField('name', 'Wide') })
    expect(doc.level).not.toBe(original)
    expect(doc.level.cols).toBe(82)
    hist.undo()
    expect(doc.level).toBe(original)
    expect(original.name).toBe('New level')
    hist.redo()
    expect(doc.level.name).toBe('Wide')
  })

  it('goto moves through the timeline', () => {
    const { doc, hist } = setup()
    for (const n of ['a', 'b', 'c']) hist.run(n, () => hist.setField('name', n))
    hist.goto(1)
    expect(doc.level.name).toBe('a')
    expect(hist.entries().map((e) => e.done)).toEqual([true, false, false])
    hist.goto(3)
    expect(doc.level.name).toBe('c')
    hist.goto(0)
    expect(doc.level.name).toBe('New level')
  })
})
