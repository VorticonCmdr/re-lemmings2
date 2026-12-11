/**
 * The 16 compiled lemming figures of VGA.RKO (CompiledFigureFrame00..15, 0x2094..0x29BA), called
 * through CompiledFigureFrameTable (0x2074) by DrawHandler_CompiledFigure. Each is straight-line code
 * of these instructions, transcribed one token per instruction (generated from asm/VGA.asm):
 *   +n / -n  add di, n / sub di, n (inc di = +1)       b / h / c  mov al, bl / bh / cl
 *   s        stosb (ES:DI = A000h)                       axxx       mov ax, xxxh
 *   o        out dx, ax (DX = 3C4h: Sequencer Map Mask)  r          ret
 */
export const COMPILED_FIGURES = Object.freeze([
  '+60 b s +5f s +23f h s -2a1 a202 o b s +5f s +5f h s +5f s +5f s +5f s +5f c s +5f s +5f h s -301 a402 o b s +5f h s +5f s +5f c s +5f s +5f s +5f s +5f s +5f h s -301 a802 o b s +bf h s r',
  '+1 b s +11f h s +1df s -2a2 a202 o b s +5f s +11f h s +5f s s +5f s +5e c s +5f h s -361 a402 o b s +5f s +5f s +5f h s +5f s +5f c s +5f s +5f s +5f s +5f h s -301 a802 o b s +5f h s +5f s +5f c s +5f s +5f s +5f s +5f r',
  '+61 b s +5f s +5f h s +5f s +5f c s +5f s +5f s +5f s -181 a202 o h s +11e s c s +5f s +5e h s s -302 a402 o b s +5f s +11f h s +5f s +5f s +5f c s +5f h s s -2a2 a802 o b s +5f s +5f h s +5f s +5f c s +5f s +5f s r',
  '+61 b s +5f s +5f h s +5f s +5f s +5f c s +5f s +5f s -2a1 a202 o b s +5f h s +5f s +5f c s +5f s +5f s +5f s +5f s +5f h s -2a1 a402 o b s +5f h s +1de s c s +5e h s s -2a2 a802 o b s +5f s +11f h s +bf c s r',
  '+61 b s +5f s +23f h s -2a1 a202 o b s +5f s +5f h s +5f s +5f c s +5f h s +5f c s +5f s +5f h s -301 a402 o b s +5f h s +5f s +5f c s +5f h s +5f c s +5f s +5f s +5f h s -301 a802 o b s +bf h s r',
  '+2 b s +11f h s +1df s -2a2 a202 o b s +5f s +180 h s +5f s +5e c s +5f h s -361 a402 o b s +5f s +5f s +5f h s +5f s +5f c s +5f s +5f s +5f s +5f h s -301 a802 o b s +5f h s +5f s +5f c s +5f h s +5f s +5f c s r',
  '+62 b s +5f s +5f h s +5f s +5f s +5f s +5f c s +5f s -181 a202 o h s +11f s +5f c s +5e h s s -302 a402 o b s +5f s +23f c s +5f h s s -2a2 a802 o b s +5f s +5f h s +5f c s +5f s +5f s +5f s r',
  '+62 b s +5f s +5f h s +5f s +5f s +5f c s +5f s +5f s -2a1 a202 o b s +5f h s +5f s +5f c s +5f s +5f h s +5f c s +5f s +5f h s -2a1 a402 o b s +5f h s +1de s c s +5e h s s -2a2 a802 o b s +5f s +1df c s r',
  '+60 b s +bf h s -c1 a202 o b s +5f h s +5f s +5f c s +5f s +5f s +5f s +5f s +5f h s -301 a402 o b s +5f s +5f h s +5f s +5f s +5f s +5f c s +5f s +5f h s -301 a802 o b s +5f s +23f h s r',
  '+c1 b s +5f s +1df c s -242 a202 o b s +5f h s +1df c s h s +5e s s -302 a402 o b s +5f h s +5f s +5f c s +5f s +5f h s +5f c s +5f s +5f h s -301 a802 o b s +5f s +5f h s +5f s +5f s +5f c s +5f s +5f s r',
  '+c1 b s +5f s +5f h s +5f c s +5f s +5f s +5f s -2a1 a202 o b s +5f s +23f c s +5e h s s -1e2 a402 o h s +11f s +5f c s +5f h s s -302 a802 o b s +5f s +5f h s +5f s +5f s +5f s +5f c s +5f s r',
  '+61 b s +5f h s +5f s +5f c s +5f h s +5f s +5f c s -2a1 a202 o b s +5f s +5f s +5f h s +5f s +5f c s +5f s +5f s +5f s +5f h s -301 a402 o b s +5f s +17e h s +5f s +60 c s +5f h s -362 a802 o b s +11f h s +1df s r',
  '+61 b s +bf h s -c1 a202 o b s +5f h s +5f s +5f c s +5f h s +5f c s +5f s +5f s +5f h s -301 a402 o b s +5f s +5f h s +5f s +5f c s +5f h s +5f c s +5f s +5f h s -301 a802 o b s +5f s +5f s +1df h s r',
  '+c2 b s +5f s +11f h s +bf c s -242 a202 o b s +5f h s +1df c s h s +5e s s -302 a402 o b s +5f h s +5f s +5f c s +5f s +5f s +5f s +5f s +5f h s -301 a802 o b s +5f s +5f h s +5f s +5f s +5f c s +5f s +5f s r',
  '+c2 b s +5f s +5f h s +5f s +5f c s +5f s +5f s -2a1 a202 o b s +5f s +11f h s +5f s +5f s +5f c s +5e h s s -1e2 a402 o h s +11f c s h s +5e c s +5f h s s -302 a802 o b s +5f s +5f h s +5f s +5f c s +5f s +5f s +5f s r',
  '+62 b s +5f h s +5f s +5f c s +5f s +5f s +5f s -2a1 a202 o b s +5f s +5f s +5f h s +5f s +5f c s +5f s +5f s +5f s +5f h s -301 a402 o b s +5f s +11f h s +5e s s +5e s +60 c s +5f h s -362 a802 o b s +11f h s +1df s r',
])
