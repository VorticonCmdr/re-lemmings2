// Per-file overrides of the game files (edited files, e.g. a level saved by the level editor):
// the precedence rule (src/lib/gamefiles.js layerFiles) and ui/gamesource.js's readers under
// Node, where IndexedDB is absent (overrides then live in memory only, the same code path).
import { describe, it, expect } from 'vitest'
import { readAsset } from './testutil.js'
import { layerFiles, gameKey } from '../src/lib/gamefiles.js'
import { parseLevel, serializeLevel } from '../src/lib/level.js'

describe('layerFiles', () => {
  const base = new Map([
    ['levels/level010.dat', { path: 'LEVELS/LEVEL010.DAT', url: '/game/LEVELS/LEVEL010.DAT' }],
    ['l2.ini', { path: 'L2.INI', url: '/game/L2.INI' }],
  ])

  it('returns the base itself without overrides', () => {
    expect(layerFiles(base, new Map())).toBe(base)
    expect(layerFiles(base, null)).toBe(base)
  })

  it('puts an override over the base file, keeping its spelling, and adds new files', () => {
    const b = new Uint8Array([1, 2, 3])
    const ovr = new Map([
      [gameKey('levels/Level010.dat'), { path: 'levels/Level010.dat', bytes: b, savedAt: 5 }],
      [gameKey('LEVELS/LEVEL200.DAT'), { path: 'LEVELS/LEVEL200.DAT', bytes: b, savedAt: 6 }],
    ])
    const m = layerFiles(base, ovr)
    expect(m).not.toBe(base)
    expect(base.get('levels/level010.dat').url).toBeDefined() // base untouched
    expect(m.get('levels/level010.dat')).toMatchObject({ path: 'LEVELS/LEVEL010.DAT', bytes: b, override: true })
    expect(m.get('levels/level200.dat')).toMatchObject({ path: 'LEVELS/LEVEL200.DAT', bytes: b })
    expect(m.get('l2.ini')).toBe(base.get('l2.ini'))
    expect(m.size).toBe(3)
  })
})

describe('gamesource overrides (no IndexedDB: in memory)', async () => {
  // ui/gamesource.js imports kit.js (DOM helpers used only when called) and reads game/ through
  // import.meta.glob, which Vitest supports; fetch of the bundled files is not needed here
  const gs = await import('../src/ui/gamesource.js')
  await gs.initGameSource()
  const original = readAsset('LEVELS/LEVEL010.DAT')
  const lv = parseLevel(original)
  lv.name = 'OVERRIDE TEST'
  const edited = serializeLevel(lv)

  it('reads the override first, through every reader, and the original after clearing it', async () => {
    const v0 = gs.overridesVersion()
    let calls = 0
    const off = gs.onOverridesChange(() => calls++)
    await gs.setOverride('LEVELS/LEVEL010.DAT', edited)
    expect(gs.overridesVersion()).not.toBe(v0)
    expect(calls).toBe(1)
    expect(gs.hasGameFile('levels/level010.dat')).toBe(true)
    expect(parseLevel(await gs.readGameFile('LEVELS\\LEVEL010.DAT')).name.trim()).toBe('OVERRIDE TEST')
    expect(gs.getOverride('levels/LEVEL010.dat')).toEqual(edited)
    expect(gs.overrideStamp('LEVELS/LEVEL010.DAT')).toBeGreaterThan(0)
    expect(gs.listOverrides()).toEqual([{ path: 'LEVELS/LEVEL010.DAT', size: edited.length, savedAt: expect.any(Number) }])
    expect(gs.gameSourceInfo().overrides).toBe(1)
    // platform/files.js's view (fetchInto / runWithFiles)
    expect(gs.storeSource.urlOf('levels/level010.dat')).toBe('levels/level010.dat')
    const res = await gs.storeSource.fetchFn('levels/level010.dat')
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(edited)
    // a copy each time: callers may write into it
    const a = await gs.readGameFile('LEVELS/LEVEL010.DAT')
    a[0] ^= 0xff
    expect(await gs.readGameFile('LEVELS/LEVEL010.DAT')).toEqual(edited)

    await gs.clearOverride('LEVELS/LEVEL010.DAT')
    expect(calls).toBe(2)
    expect(gs.getOverride('LEVELS/LEVEL010.DAT')).toBe(null)
    expect(gs.overrideStamp('LEVELS/LEVEL010.DAT')).toBe(0)
    expect(gs.listOverrides()).toEqual([])
    off()
  })

  it('adds files the game lacks, and clearOverrides removes them all', async () => {
    await gs.setOverride('LEVELS/LEVEL777.DAT', edited)
    await gs.setOverride('LEVELS/LEVEL010.DAT', edited)
    expect(gs.gamePaths()).toContain('LEVELS/LEVEL777.DAT')
    expect(gs.gamePaths().filter((p) => gameKey(p) === 'levels/level010.dat')).toHaveLength(1)
    expect(gs.listOverrides().map((o) => o.path)).toEqual(['LEVELS/LEVEL010.DAT', 'LEVELS/LEVEL777.DAT'])
    await gs.clearOverrides()
    expect(gs.hasGameFile('LEVELS/LEVEL777.DAT')).toBe(false)
    expect(gs.listOverrides()).toEqual([])
  })
})
