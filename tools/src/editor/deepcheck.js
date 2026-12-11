/**
 * Runs the game's level setup on the edited level in a worker (deepcheck.worker.js) and reports
 * what the original code would do with it: {status: 'ok', image, ms} | {status: 'error', message,
 * game} | {status: 'running'}. Debounced; a newer request supersedes an older one; a run that
 * does not finish in TIMEOUT_MS is reported (the worker is replaced).
 */
import { hasGameFile, readGameFile } from '../ui/gamesource.js'

const MODULES = ['AUTORUN', 'VGA', 'TEXT', 'LOAD', 'PROCESS', 'L2', 'BOBS256', 'GAL'].map((n) => `${n}.RKO`)
const TIMEOUT_MS = 8000

export class DeepCheck {
  /** @param {(result) => void} onResult */
  constructor(onResult, { delay = 600 } = {}) {
    this.onResult = onResult
    this.delay = delay
    this.seq = 0
    this.sent = new Set()
    this.timer = 0
  }

  worker() {
    if (!this.w) {
      this.w = new Worker(new URL('./deepcheck.worker.js', import.meta.url), { type: 'module' })
      this.sent = new Set()
      this.w.onmessage = (e) => this.message(e.data)
      this.w.onerror = (e) => { e.preventDefault?.(); this.finish({ status: 'error', message: `The check could not run: ${e.message ?? 'worker error'}`, game: false }) }
    }
    return this.w
  }

  /** schedules a check of `bytes` (serializeLevel) as level `slot` */
  request(bytes, slot) {
    clearTimeout(this.timer)
    this.pending = { bytes, slot }
    this.timer = setTimeout(() => this.run(), this.delay)
  }

  async files(paths) {
    const out = []
    for (const p of paths) {
      if (this.sent.has(p.toLowerCase())) continue
      const b = await readGameFile(p).catch(() => null)
      if (b) { out.push([p, b]); this.sent.add(p.toLowerCase()) }
    }
    return out
  }

  async run(extra = []) {
    const job = this.pending
    if (!job) return
    const id = ++this.seq
    this.current = { id, job }
    this.onResult({ status: 'running' })
    const files = await this.files([...MODULES, ...extra])
    if (this.current?.id !== id) return
    clearTimeout(this.watchdog)
    this.watchdog = setTimeout(() => {
      if (this.current?.id !== id) return
      this.w?.terminate()
      this.w = null
      this.finish({ status: 'error', message: 'The game’s setup did not finish (it may loop forever on this level).', game: true })
    }, TIMEOUT_MS)
    this.worker().postMessage({ id, slot: job.slot, bytes: job.bytes, files })
  }

  async message(d) {
    if (d.id !== this.current?.id) return
    if (d.need) {
      const want = d.need.filter((p) => hasGameFile(p) && !this.sent.has(p.toLowerCase()))
      if (want.length && (this.rounds = (this.rounds ?? 0) + 1) < 40) { this.pending = this.current.job; this.run(want); return }
      this.finish({ status: 'error', message: `Game files missing: ${d.need.join(', ')}`, game: false })
      return
    }
    this.rounds = 0
    if (d.ok) this.finish({ status: 'ok', image: d.image, ms: d.ms, stats: d.stats })
    else this.finish({ status: 'error', message: d.error, game: d.game })
  }

  finish(r) {
    clearTimeout(this.watchdog)
    this.current = null
    this.onResult(r)
  }

  dispose() { clearTimeout(this.timer); clearTimeout(this.watchdog); this.w?.terminate(); this.w = null }
}
