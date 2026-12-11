/**
 * The editor places object pieces with ui/levelview.js objectPieces, a transcription of
 * L2.RKO's BuildObjectInstance. Checked here against the ObjList the (verified) JS level
 * setup builds, for every shipped level: same pieces, same positions, same order.
 */
import { describe, it, expect } from 'vitest'
import { readAsset, listAssets } from '../testutil.js'
import { setupLevel } from '../../src/game/l2/setup.js'
import { L2V } from '../../src/game/l2/layout.js'
import { parseLevel } from '../../src/lib/level.js'
import { parseStyle } from '../../src/lib/style.js'
import { readGameFile } from '../game/l2/harness.js'
import { objectPieces } from '../../src/ui/levelview.js'

const readModule = (n) => readAsset(`${n}.RKO`)
const readFile = readGameFile
const STYLE_FILES = ['CLASSIC', 'BEACH', 'CAVEMAN', 'CIRCUS', 'EGYPTIAN', 'HIGHLAND', 'MEDIEVAL', 'OUTDOOR', 'POLAR', 'SHADOW', 'SPACE', 'SPORTS']
const s16 = (v) => (v << 16) >> 16

describe('objectPieces matches the game ObjList', () => {
  const levels = listAssets('LEVELS', 'DAT').map((p) => Number(/LEVEL(\d+)/.exec(p)[1])).sort((a, b) => a - b)
  const styles = new Map()
  it.each(levels)('LEVEL%i', { timeout: 30000 }, (n) => {
    const level = parseLevel(readAsset(`LEVELS/LEVEL${String(n).padStart(3, '0')}.DAT`))
    if (!styles.has(level.style)) styles.set(level.style, parseStyle(readAsset(`STYLES/${STYLE_FILES[level.style]}.DAT`)))
    const style = styles.get(level.style)
    const m = setupLevel({ readModule, readFile, level: n, lemmings: 60 })
    const game = []
    for (let di = m.L(L2V.ObjList); di < m.s16(m.L(L2V.pObjList)); di = (di + m.s16(di + 2)) & 0xffff) {
      const pieces = []
      const count = m.s16(di)
      for (let k = 0; k < count; k++) pieces.push([s16(m.s16(di + 0x16 + k * 8)), s16(m.s16(di + 0x18 + k * 8))])
      game.push(pieces)
    }
    const ours = level.objects.filter((o) => o.objectId !== 0xffff).map((o) => objectPieces(style.objects[o.objectId], o).map((p) => [p.x, p.y]))
    expect(game.length).toBe(level.objects.filter((o) => o.objectId !== 0xffff).length)
    expect(ours).toEqual(game)
  })
})
