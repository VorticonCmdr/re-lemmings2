/**
 * L2.RKO's sound-driver glue as the in-level frame loop reaches it (asm/L2.asm 0x47BC-0x4908):
 * SoundDriverTick, PlayTune, PlayFX, EnableSoundDrivers, StopMusic. No audio here: every call
 * the original makes into a driver (`pushf / call far [5D24h]` music, `[5D2Eh]` FX, `[5D3Eh]`
 * intro) is appended to `ctx.driverLog` as `{ drv, ah, al }` - the differential test logs the
 * same from its driver trap. An audio back end can consume the log (ADLIB.BIN services: AH=2
 * load tune, 3 tick, 4 stop, 6 fade the music out, 0Eh trigger SFX; see
 * docs/lemmings_2_audio_driver_notes.md and platform/audioEngine.js).
 */
export const SND = Object.freeze({
  IniMusic: 0x5bb5,
  IniSoundFX: 0x5bb7,
  MusicDriver: 0x5d24,
  FxHandle: 0x5d2c,
  FxDriver: 0x5d2e,
  StagingHandle: 0x5d36, // 0FFFFh = no staging buffer
  StagingPtr: 0x5d38, // far pointer to the 6400h-byte staging buffer
  IntroDriver: 0x5d3e,
  SampleHandle: 0x5d46, // the SBLAST.VOC bank (the file after its 200h-byte offset table)
  IntroActive: 0x5d4c,
  SampleOffsets: 0x5d4e, // 200h bytes: SBLAST.VOC's offset table (dwords, relative to the bank)
  SelectedIcon: 0x4c27,
  /** L2 code: FX number -> driver sound id (58 words) */
  FXTranslateTable: 0x4877,
  /** L2 code: per panel icon, the SB time constant of the icon-click sample (12 bytes) */
  IconClickFXPitch: 0x486b,
  /** L2 code: FanFare index -> FX number (4 words) */
  FanFareFXTable: 0x0c85,
})

export class NotTranscribed extends Error {}

/** services that take an argument in AL (2 = load tune, 0Eh = trigger SFX); for the others AL is whatever the caller left */
export const DRIVER_AL_SERVICES = new Set([2, 0x0e])

/** one driver call: `pushf / call dword ptr [ptr]` with AH (and AL for the services that read it) */
export function driverCall(ctx, drv, ax) {
  const ah = (ax >> 8) & 0xff
  ctx.driverLog.push(DRIVER_AL_SERVICES.has(ah) ? { drv, ah, al: ax & 0xff } : { drv, ah })
}

/** SoundDriverTick 0x47BC: AH=3 to the intro driver while [5D4Ch] = 0FFh, else to the music driver */
export function SoundDriverTick(ctx) {
  const { m } = ctx
  driverCall(ctx, m.s16(m.L(SND.IntroActive)) === 0xff ? 'intro' : 'music', 0x0300)
}

/** PlayTune 0x47D4 (far): AL = tune; only when IniMusic = 1: music driver AH=2 */
export function PlayTune(ctx, ax) {
  const { m } = ctx
  if (m.s16(m.L(SND.IniMusic)) === 1) driverCall(ctx, 'music', 0x0200 | (ax & 0xff))
}

/**
 * PlayFX 0x47E3 (far): AX = FX number. Nothing when IniSoundFX = 0. AX = FXTranslateTable[AX]
 * (cs:4877h + 2*AX, unchecked - an FX number past the 58 entries reads the code after it, as the
 * original does).
 * No FX driver loaded ([5D2Ch] = 0): high byte set -> PlayTune(AX) (@0x47FD); id 31h -> 31h +
 * selected panel icon; music driver AH=0Eh, AL = id.
 * FX driver loaded (0x4810-0x4869): high byte set -> sample AL - 0Eh + 32h; id < 31h -> sample id;
 * id >= 31h -> sample 31h with DL = IconClickFXPitch[selected icon] (a DSP time constant); DH = 1
 * (play once), DL = 0 (the sample's own rate) otherwise; then TriggerSample (below).
 * Returns the CX it leaves as `{ cx }` (TriggerSample's), `{}` where CX is untouched: no other
 * path writes CX, and every driver entry (the BIN drivers push/pop BX-ES around their dispatch,
 * the dummy is a lone iret) hands it back unchanged - only AX comes back changed.
 */
export function PlayFX(ctx, ax) {
  const { m } = ctx
  if (m.s16(m.L(SND.IniSoundFX)) === 0) return {}
  ax = m.cs16('L2', (SND.FXTranslateTable + 2 * ax) & 0xffff)
  if (m.s16(m.L(SND.FxHandle)) !== 0) return DigitizedFX(ctx, ax)
  if (ax & 0xff00) { PlayTune(ctx, ax); return {} }
  if (ax === 0x31) ax = (ax + m.s16(m.L(SND.SelectedIcon))) & 0xffff
  driverCall(ctx, 'music', 0x0e00 | (ax & 0xff))
  return {}
}

/**
 * EnableSoundDrivers 0x48EB: AH=6 to the music driver, and to the FX driver if one is loaded.
 * Despite the name (and the docs' "enable"), ADLIB.BIN's AH=6 (0x0684) starts a music FADE-OUT:
 * it sets [41h] = [42h] = 1, and while a tune plays AH=3 (0x0798) then lowers the master volume
 * [40h] by 2 every [41h] ticks, re-applying it to the channels (AH=8's 0x0693), and stops all
 * sound when it reaches 0. AH=2 resets [41h] = 0 and [40h] = FFh. (SBLAST.BIN's AH=6 is a no-op.)
 */
export function EnableSoundDrivers(ctx) {
  const { m } = ctx
  driverCall(ctx, 'music', 0x0600)
  if (m.s16(m.L(SND.FxHandle)) !== 0) driverCall(ctx, 'fx', 0x0600)
}

/** StopMusic 0x4901: AH=4 to the music driver */
export function StopMusic(ctx) {
  driverCall(ctx, 'music', 0x0400)
}

/** PlayFX's digitized branch 0x4810-0x4869 (FX driver loaded), AX = the translated sound id */
function DigitizedFX(ctx, ax) {
  const { m } = ctx
  let dx = 0x100
  if (ax & 0xff00) ax = (((ax & 0xff) - 0x0e + 0x32) & 0xff) // sub al,0Eh / add al,32h / xor ah,ah
  else if (ax >= 0x31) {
    ax = 0x31
    dx = 0x100 | m.cs8('L2', (SND.IconClickFXPitch + m.s16(m.L(SND.SelectedIcon))) & 0xffff)
  }
  return TriggerSample(ctx, ax, dx)
}

/**
 * The digitized trigger shared by PlayFX (0x481C-0x484F) and IntroPlayFX (0x467D-0x46B0), with
 * CopySampleAndTriggerSB (0x46B1-0x46E7): BX = shared 5D4Eh + 4*sample (16-bit), the entry's dword
 * = the sample's VOC file offset in the bank; GetMemPointer(BX = [5D46h], DX:AX = offset) -> ES:DI
 * (CF: return, no call). With a staging buffer ([5D36h] != 0FFFFh): size = next entry - this entry
 * (dword); high word 0 and 2400h <= size < 6400h -> `rep movsw` size/2 words (+ movsb for an odd
 * size) from ES:DI to [5D38h] and ES:DI = [5D38h]. Then AH = 0Eh, CX:BX = ES:DI, DX, `pushf / call
 * far [5D2Eh]` - logged as {drv:'fx', ah:0Eh, sample, dx, cx, bx}: `sample` (the bank index) is
 * what the audio engine plays, cx:bx the pointer the original hands SBLAST.BIN.
 * Returns `{ cx }` = the sample's segment (0x46A5 `mov cx,es`; SBLAST.BIN preserves it), or `{}`
 * when GetMemPointer fails (it preserves CX: CX untouched).
 */
export function TriggerSample(ctx, sample, dx) {
  const { m } = ctx
  const bx = (m.L(SND.SampleOffsets) + ((sample << 2) & 0xffff)) & 0xffff
  const lo = m.s16(bx)
  const hi = m.s16((bx + 2) & 0xffff)
  const p = m.kmem.pointer(m.s16(m.L(SND.SampleHandle)), ((hi << 16) | lo) >>> 0)
  if (!p.ok) return {}
  let es = p.es
  let di = p.di
  if (m.s16(m.L(SND.StagingHandle)) !== 0xffff) {
    let cx = m.s16((bx + 4) & 0xffff) - lo
    const borrow = cx < 0 ? 1 : 0
    cx &= 0xffff
    const ax = (m.s16((bx + 6) & 0xffff) - hi - borrow) & 0xffff
    if (ax === 0 && cx < 0x6400 && cx >= 0x2400) {
      const sdi = m.s16(m.L(SND.StagingPtr))
      const ses = m.s16(m.L(SND.StagingPtr + 2))
      m.copy(ses, sdi, es, di, cx) // rep movsw (cx>>1 words) + movsb when odd, forward: byte order is the same
      es = ses
      di = sdi
    }
  }
  ctx.driverLog.push({ drv: 'fx', ah: 0x0e, sample, dx, cx: es, bx: di })
  return { cx: es }
}

/**
 * IntroPlayFX 0x465D (far, the intro scripts' 'introplayfx'): `id` = the word at DS:SI. Nothing
 * when IniSoundFX = 0. No FX driver: intro driver ([5D3Eh]) AH=0Eh, AL = id - 36h. FX driver
 * loaded: id 4Fh ignored, else TriggerSample(id, DX = 100h). Returns the CX it leaves as for
 * PlayFX: `{ cx }` from TriggerSample, else `{}` (untouched).
 */
export function IntroPlayFX(ctx, id) {
  const { m } = ctx
  if (m.s16(m.L(SND.IniSoundFX)) === 0) return {}
  if (m.s16(m.L(SND.FxHandle)) === 0) { driverCall(ctx, 'intro', 0x0e00 | ((id - 0x36) & 0xff)); return {} }
  if ((id & 0xffff) === 0x4f) return {}
  return TriggerSample(ctx, id & 0xffff, 0x100)
}

/**
 * What LoadSoundDrivers (0x445F-0x44A5, 0x44B8-0x44E1; frontend/sound.js) leaves for the digitized
 * effects, for a session that does not run it (playcore's ?level=N): SBLAST.VOC's 200h-byte offset
 * table at 5D4Eh, the rest in a type-1 block (EMS: m.kmem gets enableEms if it has none) at
 * [5D46h], a 6400h-byte staging buffer at [5D36h]/[5D38h]. Returns false if a block was refused.
 */
export function loadSampleBank(m, voc) {
  if (!m.kmem.ems) m.kmem.enableEms({ mem: m.mem })
  const a = m.kmem.alloc(voc.length, 1)
  if (!a.ok) return false
  m.ws16(m.L(SND.SampleHandle), a.handle)
  for (let i = 0; i < 0x200; i++) m.ws8(m.L(SND.SampleOffsets + i), voc[i])
  // LoadFileTailToHandle: 8000h-byte reads through GetMemPointer
  for (let pos = 0x200; pos < voc.length; pos += 0x8000) {
    const p = m.kmem.pointer(a.handle, pos - 0x200)
    const chunk = voc.subarray(pos, Math.min(voc.length, pos + 0x8000))
    m.mem.set(chunk, (p.es << 4) + p.di)
  }
  m.ws16(m.L(SND.StagingHandle), 0xffff)
  const st = m.kmem.alloc(0x6400, 2)
  if (st.ok) {
    const p = m.kmem.pointer(st.handle, 0)
    m.ws16(m.L(SND.StagingHandle), st.handle)
    m.ws16(m.L(SND.StagingPtr), p.di)
    m.ws16(m.L(SND.StagingPtr + 2), p.es)
  }
  return true
}

/**
 * FanFare 0xC76 (far, AWARD.GAL / MEDALS.GAL 'fanfare'): PlayFX(FanFareFXTable[index]) - 39h, 36h,
 * 37h, 38h. Returns PlayFX's `{ cx }` / `{}` (FanFare itself only writes AX and BX).
 */
export function FanFare(ctx, index) {
  return PlayFX(ctx, ctx.m.cs16('L2', (SND.FanFareFXTable + 2 * index) & 0xffff))
}
