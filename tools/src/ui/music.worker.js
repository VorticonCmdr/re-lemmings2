// Renders an AdLib tune off the main thread (a full tune is minutes of emulated driver ticks).
import { renderDriverTune } from '../game/platform/audioOffline.js'

self.onmessage = (e) => {
  const { id, bin, tune } = e.data
  try {
    const r = renderDriverTune(bin, tune)
    self.postMessage({ id, r }, [r.samples.buffer])
  } catch (err) {
    self.postMessage({ id, error: String(err?.message ?? err) })
  }
}
