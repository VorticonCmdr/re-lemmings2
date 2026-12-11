/**
 * The frontend with the real JS GAL runtime (galbridge.js), driven like a player: title menu ->
 * PLAY -> level info (INFO.GAL, CreateSmallMap) -> the level (l2/mainloop.js) -> nuke -> results
 * (MEDALS.GAL) -> Menu -> MAP (tribe map) -> Escape. Screens are checked by the script running
 * and the state the game keeps; set FRONTEND_PNG=<dir> to dump screenshots.
 */
import { expect, test } from 'vitest'
import { writeFileSync } from 'node:fs'
import { createFrontend } from '../../../src/game/frontend/index.js'
import { readGameFile } from '../l2/harness.js'
import { readModule } from './harness.js'
import { png } from '../gal/runtime-harness.js'
import { FE } from '../../../src/game/frontend/layout.js'

const DIR = process.env.FRONTEND_PNG

test('title -> play -> level -> nuke -> results -> menu -> map -> circus', () => {
  const f = createFrontend({ readModule, readFile: readGameFile })
  const m = f.m
  let r = { mode: 'boot' }
  const shot = (tag) => { if (DIR) writeFileSync(`${DIR}/e2e-${tag}.png`, png(f.image())) }
  const idle = (n, x = 160, y = 100) => { for (let i = 0; i < n; i++) r = f.step({ mouse: { x, y, buttons: 0 } }) }
  /** hold the pointer on (x, y), clicking now and then, until the screen changes */
  const click = (x, y) => {
    const s0 = `${r.mode}${r.script}`
    for (let n = 0; n < 400 && `${r.mode}${r.script}` === s0; n++) r = f.step({ mouse: { x, y, buttons: n % 20 < 3 ? 1 : 0 } })
  }
  idle(250)
  expect(r).toMatchObject({ mode: 'gal', script: 0x0d })
  shot('1-menu')
  click(40, 133) // PLAY
  expect(r).toMatchObject({ mode: 'gal', script: 0x0a })
  idle(200)
  shot('2-info')
  expect(m.s16(m.L(FE.CurrentTribe))).toBe(1) // Beach
  click(150, 107) // the hand: play this level
  expect(r).toMatchObject({ mode: 'level', level: 10 })
  idle(300)
  shot('3-level')
  for (let k = 0; k < 2; k++) for (let n = 0; n < 6; n++) r = f.step({ mouse: { x: 305, y: 168, buttons: n < 3 ? 1 : 0 } }) // nuke twice
  for (let n = 0; n < 3000 && r.mode === 'level'; n++) idle(1)
  expect(r).toMatchObject({ mode: 'gal', script: 0x0c })
  expect(f.fe.events).toContain('MLOut 0')
  idle(250)
  shot('4-results')
  click(225, 168) // Menu
  expect(r).toMatchObject({ mode: 'gal', script: 0x0d })
  // the level's record: nobody saved, no medal - LevelResultsScreen keeps the better (signed) count
  expect(m.s16(m.L(FE.Progress) + 4 * 10)).toBe(0)
  idle(250)
  click(40, 158) // MAP
  expect(r).toMatchObject({ mode: 'gal', script: 0x0b })
  idle(200)
  shot('5-map')
  click(255, 75) // the circus tent
  expect(r).toMatchObject({ mode: 'gal', script: 0x0a })
  expect(m.s16(m.L(FE.CurrentTribe))).toBe(3) // Circus
  idle(200)
  shot('6-info-circus')
}, 20000)
