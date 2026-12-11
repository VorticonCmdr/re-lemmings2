/**
 * `MUSIC/SBLAST.VOC` — despite the name, not a single audio file: a 512-byte
 * (`0x200`) header table of up to 128 `u32le` offsets, followed by that many
 * back-to-back, completely standard **Creative Voice Files** ("VOC" - the DOS
 * Sound Blaster sample format, publicly documented, not proprietary to this
 * game or GSCM-compressed like everything else in this repo). Confirmed
 * against the real file, not assumed from the `.VOC` extension alone: every
 * embedded sub-file's own 26-byte header checksum (`~version + 0x1234`)
 * validates, and every entry's block chain accounts for every byte up to the
 * next entry's start offset (or EOF for the last one) with zero slack.
 *
 * Table entries are **relative to the start of the first embedded file**, not
 * the start of `SBLAST.VOC` itself - entry `i`'s absolute offset is
 * `entry[i] + 0x200` (so entry 0 is always `0`, since the first sub-file sits
 * immediately after the table). Confirmed by cross-referencing every table
 * entry against a raw scan for `"Creative Voice File"` magic occurrences: all
 * 80 real entries (indices 0-79; the rest of the 128-slot table is
 * zero-padded) line up exactly. This is the same "index table over
 * concatenated/pointed-to records" shape as `ICONS.DAT`/`PANEL.DAT`'s raw
 * sprite frames and `STYLES/*.DAT`'s L2BI/L2SI pointer tables - just built
 * from real, unmodified third-party VOC files instead of a proprietary
 * format.
 *
 * All 80 entries use plain 8-bit unsigned PCM (VOC codec 0). Entries 0-78 are
 * a single sound-data block each (a short SFX); entry 79 - unbounded by the
 * table (nothing marks where it ends but EOF) - is much longer, with 4
 * sound-data blocks separated by 3 silence gaps, plausibly a fanfare/jingle
 * rather than a short effect. This is very likely the digitized/"Sound
 * Blaster path" counterpart to `MUSIC/ADLIB.BIN`'s register-synthesized SFX
 * table (see docs/lemmings_2_audio_driver_notes.md's `PlayFX` notes - it
 * calls through a second, distinct cached driver pointer for exactly this
 * path) - not confirmed by tracing that call site against this specific
 * index space, just consistent with what's already known.
 *
 * Block types actually present in this file - 0 (terminator), 1 (sound
 * data), 3 (silence) - are fully decoded and tested against every real
 * entry. The rest of the public VOC block spec (2 continuation, 4 marker, 5
 * text, 6/7 repeat, 8 extended/stereo, 9 new-format sound data) is
 * implemented for completeness but untested against real data here, since
 * none of this file's 80 entries use them - unsupported codecs inside those
 * blocks are skipped with a warning rather than guessed at.
 */

import { Reader } from './reader.js'

export const VOC_MAGIC = 'Creative Voice File\x1a'
export const TABLE_BYTES = 0x200
const TABLE_MAX_ENTRIES = TABLE_BYTES / 4

function u24le(bytes, off) {
  return bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16)
}

/** Reads the header table, returning each real entry's absolute file offset (stops at the first zero entry past index 0). */
export function readIndexTable(bytes) {
  const r = new Reader(bytes)
  const offsets = []
  for (let i = 0; i < TABLE_MAX_ENTRIES; i++) {
    const rel = r.u32le()
    if (rel === 0 && i > 0) break
    offsets.push(rel + TABLE_BYTES)
  }
  return offsets
}

/**
 * Decodes one embedded standalone VOC file spanning `[start, end)`.
 * @returns {{start:number, end:number, headerSize:number, version:number, checksumValid:boolean, blocks:object[], sampleRate:number, pcm:Uint8Array, trailingBytes:number, warnings:string[]}}
 */
export function parseVocFile(bytes, start, end) {
  const r = new Reader(bytes, start)
  const magic = r.ascii(20)
  if (magic !== VOC_MAGIC) throw new Error(`bad VOC magic at 0x${start.toString(16)}: ${JSON.stringify(magic)}`)
  const headerSize = r.u16le()
  const version = r.u16le()
  const checksum = r.u16le()
  const checksumValid = checksum === ((~version + 0x1234) & 0xffff)

  const blocks = []
  const pcmParts = []
  const warnings = []
  let sampleRate = null
  let pos = start + headerSize

  while (pos < end) {
    const blockType = bytes[pos]
    if (blockType === 0) {
      blocks.push({ type: 0, name: 'terminator' })
      pos += 1
      break
    }
    const blockLen = u24le(bytes, pos + 1)
    const d = pos + 4

    switch (blockType) {
      case 1: {
        const freqDiv = bytes[d]
        const codec = bytes[d + 1]
        const rate = Math.round(1000000 / (256 - freqDiv))
        blocks.push({ type: 1, name: 'soundData', rate, codec, length: blockLen - 2 })
        if (sampleRate === null) sampleRate = rate
        else if (rate !== sampleRate) warnings.push(`0x${pos.toString(16)}: sound-data rate ${rate} differs from established ${sampleRate} - concatenated PCM may play this segment at the wrong speed`)
        if (codec === 0) pcmParts.push({ kind: 'data', bytes: bytes.subarray(d + 2, d + blockLen) })
        else warnings.push(`0x${pos.toString(16)}: unsupported codec ${codec}, skipped`)
        break
      }
      case 2: {
        blocks.push({ type: 2, name: 'continuation', length: blockLen })
        pcmParts.push({ kind: 'data', bytes: bytes.subarray(d, d + blockLen) })
        break
      }
      case 3: {
        const samples = bytes[d] | (bytes[d + 1] << 8)
        const freqDiv = bytes[d + 2]
        const rate = Math.round(1000000 / (256 - freqDiv))
        blocks.push({ type: 3, name: 'silence', samples, rate })
        pcmParts.push({ kind: 'silence', samples, rate })
        break
      }
      case 4:
        blocks.push({ type: 4, name: 'marker', marker: bytes[d] | (bytes[d + 1] << 8) })
        break
      case 5:
        blocks.push({ type: 5, name: 'text', text: String.fromCharCode(...bytes.subarray(d, d + blockLen)) })
        break
      case 6:
        blocks.push({ type: 6, name: 'repeatStart', count: bytes[d] | (bytes[d + 1] << 8) })
        break
      case 7:
        blocks.push({ type: 7, name: 'repeatEnd' })
        break
      case 8:
        blocks.push({ type: 8, name: 'extended', timeConstant: bytes[d] | (bytes[d + 1] << 8), pack: bytes[d + 2], mode: bytes[d + 3] })
        warnings.push(`0x${pos.toString(16)}: type 8 (extended/stereo) present but not applied to the following sound-data block`)
        break
      case 9: {
        const rate = bytes[d] | (bytes[d + 1] << 8) | (bytes[d + 2] << 16) | (bytes[d + 3] << 24)
        const bitsPerSample = bytes[d + 4]
        const channels = bytes[d + 5]
        const codec = bytes[d + 6] | (bytes[d + 7] << 8)
        blocks.push({ type: 9, name: 'newSoundData', rate, bitsPerSample, channels, codec, length: blockLen - 12 })
        if (sampleRate === null) sampleRate = rate
        if (codec === 0 && bitsPerSample === 8 && channels === 1) pcmParts.push({ kind: 'data', bytes: bytes.subarray(d + 12, d + blockLen) })
        else warnings.push(`0x${pos.toString(16)}: unsupported new-format codec/bits/channels (${codec}/${bitsPerSample}/${channels}), skipped`)
        break
      }
      default:
        warnings.push(`0x${pos.toString(16)}: unknown block type ${blockType}, stopped decoding`)
        pos = end
        continue
    }
    pos += 4 + blockLen
  }

  const trailingBytes = end - pos
  const effectiveRate = sampleRate ?? 8000
  const chunks = pcmParts.map((part) => {
    if (part.kind === 'data') return part.bytes
    const n = Math.round((part.samples / part.rate) * effectiveRate)
    return new Uint8Array(n).fill(128) // 128 = silence at the unsigned-8-bit PCM midpoint
  })
  const pcm = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
  let off = 0
  for (const c of chunks) {
    pcm.set(c, off)
    off += c.length
  }

  return { start, end, headerSize, version, checksumValid, blocks, sampleRate: effectiveRate, pcm, trailingBytes, warnings }
}

/** Parses the whole file: the index table plus every embedded VOC entry it points to. */
export function parseVocBank(bytes) {
  const offsets = readIndexTable(bytes)
  const entries = offsets.map((start, i) => {
    const end = i + 1 < offsets.length ? offsets[i + 1] : bytes.length
    return { index: i, ...parseVocFile(bytes, start, end) }
  })
  return { offsets, entries }
}

/** Converts 8-bit unsigned PCM to Web-Audio-ready `Float32` samples in `[-1, 1]`. */
export function pcm8ToFloat32(pcm) {
  const out = new Float32Array(pcm.length)
  for (let i = 0; i < pcm.length; i++) out[i] = (pcm[i] - 128) / 128
  return out
}
