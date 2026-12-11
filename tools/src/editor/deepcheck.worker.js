/**
 * Deep validation in a worker: runs the game's own level setup (the transcribed L2.RKO
 * StartNewGame, verified byte for byte against the original) on the edited level, plus one
 * frame, and returns the first screen. A GameError is something the original would hang or
 * fail on. Protocol (deepcheck.js):
 *   in:  {id, slot, bytes, files: [[path, Uint8Array], ...]}   (files are kept between runs)
 *   out: {id, ok: true, image: {width, height, data}, ms} | {id, need: [paths]} | {id, error, game: bool}
 */
import { createPlaySession } from '../game/playcore.js'
import { createFileStore, normPath } from '../game/platform/files.js'
import { GameError } from '../game/l2/machine.js'

const store = createFileStore()

self.onmessage = (e) => {
  const { id, slot, bytes, files } = e.data
  for (const [p, b] of files ?? []) store.add(p, b)
  const levelKey = normPath(`levels/level${String(slot).padStart(3, '0')}.dat`)
  const readFile = (p) => (normPath(p) === levelKey ? bytes : store.readFile(p))
  store.missing.clear()
  const t0 = performance.now()
  try {
    const s = createPlaySession({ readModule: store.readModule, readFile, level: slot })
    s.frame({ mouse: { x: 160, y: 100, buttons: 0 }, keys: [], ticks: 4 })
    const img = s.image()
    self.postMessage({ id, ok: true, image: { width: img.width, height: img.height, data: img.data }, ms: Math.round(performance.now() - t0), stats: s.stats() }, [img.data.buffer])
  } catch (err) {
    const need = [...store.missing].filter((k) => k !== levelKey)
    if (need.length && !(err instanceof GameError)) { self.postMessage({ id, need }); return }
    self.postMessage({ id, error: String(err?.message ?? err), game: err instanceof GameError })
  }
}
