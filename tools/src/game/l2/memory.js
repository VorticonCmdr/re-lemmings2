/**
 * The kernel's memory manager (L2.EXE AllocMem 0x14B0, GetMemPointer 0x15A0, FreeMem 0x1659),
 * DOS blocks only - the model both the JS level setup and the emulator harness use, so both
 * sides get the same handles and segments and their memory compares byte for byte.
 *
 * Contracts (asm/L2.EXE.asm headers):
 *  - AllocMem(DX:AX = size, BX = type): size rounded up to 16; type 2 (DOS) or 1 (EMS if
 *    available, else DOS) gives a DOS block; type 8 (EMS only) fails with AX = 8001h, since this
 *    model has no EMS - exactly what LOAD.RKO's file cache asks for, so every file goes through
 *    the plain DOS read path, as on a machine without EMS. Handle = BL slot index | BH 2.
 *  - GetMemPointer(BX, DX:AX = offset): ES = block segment + offset/16, DI = offset & 0Fh
 *    (normalised, no bound check). A handle whose BH is not 2 fails with AX = 8004h.
 *  - FreeMem(BX): the slot and the DOS block are released.
 *
 * Fixed choices (the real values are whatever DOS gave the game): blocks come first-fit from
 * a heap of paragraphs [heapSeg, endSeg) with a one-paragraph arena header in front of each
 * block, like DOS's MCBs (INT 21h AH=48h default strategy); the first slot handed out is
 * FIRST_SLOT, the kernel's own blocks (its stack/shared segment, the pending-fixup heap and the
 * eight module code blocks) having taken the slots below it. Freeing and re-allocating the
 * same sizes in the same order gives the same segments - ColdStart relies on that: it fetches
 * the level blocks' segments in InitVGA between AllocMemoryTable(1) and FreeMemoryTable(1), and
 * StartNewGame's AllocMemoryTable(1) must find the same blocks again (LevelInit uses MAP+0Ch
 * before InitVGA is called a second time).
 *
 * Optional EMS (`enableEms`, off by default): the kernel's EMS pool (AllocMem 0x14E4-0x1526,
 * GetMemPointer 0x15F1-0x164F, FreeMem 0x169D-0x17D4) with the mapping into a 64 KB page frame
 * in `mem`. Only the Sound Blaster effects need it: LoadSoundDrivers allocates SBLAST.VOC's
 * 676 KB sample bank with type 1, which cannot fit in conventional memory. `fileCache: false`
 * (the default) still refuses type 8 (8001h, as without EMS): with EMS, LOAD.RKO would also cache
 * every file it opens in EMS, which the port's file reads do not model - so a machine with
 * `enableEms()` is "EMS for the kernel's type-1 requests", not a full EMS machine.
 */
export const FIRST_SLOT = 10
export const SLOT_COUNT = 0x80

export class KernelMemory {
  /** @param {number} heapSeg  first free paragraph  @param {number} endSeg  end (exclusive) */
  constructor(heapSeg, endSeg = 0xa000) {
    this.heapSeg = heapSeg
    this.endSeg = endSeg
    /** slot -> {seg, paras} | null */
    this.slots = new Array(SLOT_COUNT).fill(null)
    /** slot -> segment of the DOS block it last held: FreeMem clears only the record's kind byte, so
     * GetMemPointer (which tests the handle's BH, not the record) still answers the old segment */
    this.stale = new Array(SLOT_COUNT).fill(0)
    for (let i = 0; i < FIRST_SLOT; i++) this.slots[i] = { kernel: true }
    this.log = []
    this.ems = null
    this.staleEms = new Array(SLOT_COUNT).fill(null)
  }

  /**
   * EMS for type-1 (and with `fileCache`, type-8) requests: `bytes` free in one pool (the
   * kernel's EmsBytesFree), mapped 16 KB pages at a time into `frameSeg` (physical pages 0-3) of
   * `mem` (the machine's memory: writes through the frame reach the pool on the next remapping).
   */
  enableEms({ mem, frameSeg = 0xe000, bytes = 0x200000, fileCache = false }) {
    this.ems = { mem, frameSeg, free: bytes, cursor: 0, pool: new Uint8Array(bytes), mapped: [-1, -1, -1, -1], fileCache }
  }

  /** EMS mapping (INT 67h AH=44h) of logical page `lp` into the unmapped physical page `pp` */
  #map(pp, lp) {
    const e = this.ems
    const at = (e.frameSeg << 4) + pp * 0x4000
    if (lp * 0x4000 + 0x4000 > e.pool.length) throw new Error(`EMS: logical page ${lp} past the pool (EmsError)`)
    e.mem.set(e.pool.subarray(lp * 0x4000, lp * 0x4000 + 0x4000), at)
    e.mapped[pp] = lp
  }

  /** writes the frame back to the pool and forgets the mapping (before the pool moves) */
  #unmapAll() {
    const e = this.ems
    for (let pp = 0; pp < 4; pp++) {
      if (e.mapped[pp] < 0) continue
      const at = (e.frameSeg << 4) + pp * 0x4000
      e.pool.set(e.mem.subarray(at, at + 0x4000), e.mapped[pp] * 0x4000)
      e.mapped[pp] = -1
    }
  }

  #allocEms(size) {
    const e = this.ems
    if (e.free < size) return { ok: false, ax: 0x8001 }
    e.free -= size // before the slot search: a full table leaks it (original)
    const slot = this.slots.indexOf(null)
    if (slot < 0) return { ok: false, ax: 0x8003 }
    this.slots[slot] = { ems: true, addr: e.cursor, size }
    e.cursor += size
    const handle = 0x800 | slot
    this.log.push(['alloc', handle, 'ems', size])
    return { ok: true, handle, ems: true }
  }

  /** @returns {{ok: true, handle: number, seg: number} | {ok: false, ax: number}} */
  alloc(size, type) {
    size = (size + 15) & ~15
    if (this.ems && type & 1 && this.ems.free >= size) return this.#allocEms(size)
    if (this.ems?.fileCache && type & 8 && !(type & 1)) return this.#allocEms(size)
    if (type & 1 || type & 2) {
      // EMS is never available here: type 1 falls back to DOS
    } else if (type & 8) return { ok: false, ax: 0x8001 }
    else return { ok: false, ax: 0x8002 }
    const slot = this.slots.indexOf(null)
    const paras = size >>> 4
    const seg = this.#firstFit(paras)
    if (seg < 0) return { ok: false, ax: 0x8001 }
    if (slot < 0) return { ok: false, ax: 0x8003 } // the kernel leaks the DOS block here; nobody reaches it
    this.slots[slot] = { seg, paras }
    const handle = 0x200 | slot
    this.log.push(['alloc', handle, seg, size])
    return { ok: true, handle, seg }
  }

  #firstFit(paras) {
    const used = this.slots.filter((s) => s && !s.kernel && !s.ems).map((s) => [s.seg - 1, s.seg + s.paras]).sort((a, b) => a[0] - b[0])
    let at = this.heapSeg
    for (const [from, to] of used) {
      if (from - at >= paras + 1) break
      at = Math.max(at, to)
    }
    return at + paras + 1 <= this.endSeg ? at + 1 : -1
  }

  /** @returns {{ok: true, es: number, di: number} | {ok: false, ax: number}} */
  pointer(handle, offset) {
    if ((handle >> 8) & 8 && !((handle >> 8) & 2) && this.ems) return this.#pointerEms(handle, offset)
    const s = this.slots[handle & 0xff]
    if ((handle >> 8) !== 2 || (s && s.kernel)) return { ok: false, ax: 0x8004 }
    // a freed (or never used) DOS slot: the record's address is still there (L2.EXE 0x15D2)
    const seg = s ? s.seg : this.stale[handle & 0xff]
    return { ok: true, es: (seg + (offset >>> 4)) & 0xffff, di: offset & 15 }
  }

  /** GetMemPointer's EMS path: maps up to 4 pages from the offset's page; ES = the frame */
  #pointerEms(handle, offset) {
    const s = this.slots[handle & 0xff] ?? this.staleEms[handle & 0xff]
    if (!s || !s.ems) return { ok: false, ax: 0x8004 }
    const lin = s.addr + offset
    const lp = Math.floor(lin / 0x4000)
    const di = lin % 0x4000
    const left = s.size - offset
    if (left < 0) return { ok: false, ax: 0x8004 }
    let n = Math.ceil((left + di) / 0x4000)
    if (n === 0) throw new Error('EMS GetMemPointer: page count 0 (loop 65536 -> EmsError, original bug)')
    if (n > 4) n = 4
    this.#unmapAll() // every mapped page back to the pool first: a page may move to another frame slot
    for (let i = 0; i < n; i++) this.#map(i, lp + i)
    return { ok: true, es: this.ems.frameSeg, di, ax: left & 0xffff }
  }

  /** FreeMem's EMS path: the last block only returns its bytes; others are compacted away */
  #freeEms(slot) {
    const e = this.ems
    const s = this.slots[slot]
    this.slots[slot] = null
    if (!s?.ems) return false
    this.staleEms[slot] = s
    if (s.addr + s.size === e.cursor) { e.free += s.size; return false } // cursor not moved back (original)
    this.#unmapAll()
    e.pool.copyWithin(s.addr, s.addr + s.size, e.cursor)
    e.free += s.size
    for (const o of this.slots) if (o?.ems && o.addr >= s.addr) o.addr -= s.size
    e.cursor -= s.size
    return false
  }

  /** @returns {boolean} CF */
  free(handle) {
    if ((handle >> 8) & 8 && !((handle >> 8) & 2) && this.ems) { this.log.push(['free', handle]); return this.#freeEms(handle & 0xff) }
    if ((handle >> 8) !== 2) return true
    const s = this.slots[handle & 0xff]
    if (s && !s.kernel) { this.stale[handle & 0xff] = s.seg; this.slots[handle & 0xff] = null }
    this.log.push(['free', handle])
    return false
  }

  /** Installs this model as the emulator's AllocMem/GetMemPointer/FreeMem kernel publics. */
  install(machine) {
    const k = machine.kernel
    k.AllocMem = (cpu) => {
      const r = this.alloc(((cpu.dx << 16) | cpu.ax) >>> 0, cpu.bx)
      if (!r.ok) { cpu.ax = r.ax; cpu.cf = 1; return }
      cpu.bx = r.handle; cpu.ax = (((cpu.dx << 16) | cpu.ax) + 15) & 0xfff0; if (!r.ems) cpu.es = r.seg; cpu.cf = 0
    }
    k.GetMemPointer = (cpu) => {
      const r = this.pointer(cpu.bx, ((cpu.dx << 16) | cpu.ax) >>> 0)
      if (!r.ok) { cpu.ax = r.ax; cpu.cf = 1; return }
      cpu.es = r.es; cpu.di = r.di; if (r.ax !== undefined) cpu.ax = r.ax; cpu.cf = 0
    }
    k.FreeMem = (cpu) => { cpu.cf = this.free(cpu.bx) ? 1 : 0 }
  }
}
