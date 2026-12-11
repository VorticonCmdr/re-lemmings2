/**
 * PRACTICE.GAL's skill selection (script 10h, L2's PracticeLevelSelectScreen 0xA9B) through the
 * frontend and the JS GAL runtime, with scripted input. Its selection loop (0x54C-0x5C7) waits for
 * the page flip inside the VM (DrawOwnBobNow) on every pass and never yields otherwise; the
 * session hands control back after such a pass ('inline', runtime.js galSession) - before, one
 * step never returned (the VGA log grew until the heap ran out).
 */
import { expect, test } from 'vitest'
import { createFrontend } from '../../../src/game/frontend/index.js'
import { readGameFile } from '../l2/harness.js'
import { readModule } from '../frontend/harness.js'
import { FE } from '../../../src/game/frontend/layout.js'

test('practice: title -> PRACTICE -> pick a skill -> the practice level', () => {
  const f = createFrontend({ readModule, readFile: readGameFile })
  let r = { mode: 'boot' }
  for (let i = 0; i < 250; i++) r = f.step({ mouse: { x: 160, y: 100, buttons: 0 } })
  expect(r).toMatchObject({ mode: 'gal', script: 0x0d })
  for (let n = 0; n < 400 && r.script === 0x0d; n++) r = f.step({ mouse: { x: 120, y: 183, buttons: n % 20 < 3 ? 1 : 0 } }) // PRACTICE
  expect(r).toMatchObject({ mode: 'gal', script: 0x10 })
  const t0 = f.fe.galRuntime.tickCount
  let steps = 0
  for (let n = 0; n < 200; n++, steps++) {
    r = f.step({ mouse: { x: 160, y: 100, buttons: 0 } }) // idle on the skill grid: each step returns
    expect(f.fe.galRuntime.tickCount - t0).toBeLessThan(4 * (steps + 1) + 10)
  }
  expect(r).toMatchObject({ mode: 'gal', script: 0x10 })
  // point at a skill on the grid (above y 125: slot = x/32 + 10*(y/25), 0x5A6) and click it,
  // then click the button at the bottom (x 60h-E2h, y B7h-C7h, 0x3C0)
  const click = (x, y, n0 = 20) => { for (let n = 0; n < n0 && r.mode === 'gal'; n++) r = f.step({ mouse: { x, y, buttons: n >= 10 && n < 13 ? 1 : 0 } }) }
  const rt = f.fe.galRuntime
  const ctx = (o) => rt.m.r16(rt.s16(rt.w.at.GalContextSeg), rt.s16(rt.w.at.GalContextOff) + o)
  click(8 + 32 * 2, 8 + 25)
  click(160, 190)
  expect(ctx(0)).toBe(12) // the chosen skill
  // then one of the four buttons (x 8-48h / 58-98h / A8-E8h / F8-138h, y A7h-C7h, 0x6AE; the
  // second answers 6 in ctx+10h, which L2 turns into practice level 906, 0xAB4)
  for (let n = 0; n < 60; n++) r = f.step({ mouse: { x: 120, y: 180, buttons: 0 } })
  click(120, 180, 300)
  expect(r).toMatchObject({ mode: 'level', level: 906 })
  expect(f.m.s16(f.m.L(FE.PracticeFlag))).toBe(0xff)
  for (let n = 0; n < 50; n++) r = f.step({ mouse: { x: 160, y: 100, buttons: 0 } })
  expect(r.mode).toBe('level')
}, 60000)
