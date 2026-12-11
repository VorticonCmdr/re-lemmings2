# `ARK.ANM` — format (confirmed from the game's player code)

`ARK.ANM` (187860 bytes, `game/ARK.ANM`) is a 100-frame, full-screen Mode-X animation. Its player is
`VGA.RKO`'s exported `DO_THE_ANIM` (`asm/VGA.asm`, code offsets `0x4AFB`-`0x4D27`), which opens the
file by the name `"ark.anm"` (shared `0x450A`). Its only caller is `L2.RKO` at `0x0BFC`, which runs it
after a 12-iteration check over per-tribe records (`sub_EAD`, `L2.asm` `0x0BD5`-`0x0BED`), i.e. this is
the end-of-game sequence, not the intro. All offsets below are VGA.RKO code offsets unless stated.

Decoder: `tools/src/lib/anm.js` (`decodeAnmFrames`, `decodeAnm`, `readPalette`, `planesToLinear`).
Tests: `tools/test/anm.test.js`.

## Layout

No header, no `FORM`/`GSCM` wrapper. The file is read strictly sequentially.

| Offset | Size | Contents |
|---|---|---|
| `0x000` | `0x300` | Palette: 256 RGB triples, 6-bit VGA DAC values (0-63) |
| `0x300` | variable | 1 key frame, then 99 delta frames; each frame = 4 plane streams (planes 0,1,2,3) |

No frame, plane or length fields exist. A plane stream ends when it has produced exactly 16000 bytes.

## Evidence

| Rule | Code evidence |
|---|---|
| File opened by name `ark.anm` | `mov si,450Ah` + `CALLF OpenFile` @`0x4B46`/`0x4B49` |
| First 0x300 bytes are the palette, read straight into `LevelPalette` (shared `0x3217`) | `mov di,3217h; mov ax,300h; xor dx,dx; CALLF ReadBytes` @`0x4B52`-`0x4B5A` |
| Palette used as-is (6-bit, no scaling or reordering) | `sub_3630` calls `SetLevelColours` @`0x3659`, which zeroes the working palette (shared `0x3517`) and sets `fFade = 8` (@`0x3466`). After the key frame, `DO_THE_ANIM` calls `FadePalette` until bit 3 clears (@`0x4B9F`-`0x4BA9`); bit 3 steps each working byte by up to +-4 toward the raw `LevelPalette` byte (@`0x34E8`-`0x3526`) and uploads it with `SetVGACols`. Never re-sent later in the routine. The mono-monitor grayscale path in `SetLevelColours` runs *before* the palette is read, so it never touches this palette. |
| Rest of the stream read sequentially through a 0x2000-byte buffer | `sub_4A72` refills with `ReadBytes AX=2000h` when the read pointer reaches the buffer end (@`0x4A77`-`0x4A93`); start/end set @`0x4B03`-`0x4B0F` |
| Word operands are little-endian | `sub_4AAA`: first byte -> `BL`, second -> `AH`, `AL=BL` (@`0x4AB0`-`0x4ABA`) |
| Key frame: 4 plane streams, planes 0..3 in order | Map Mask `0x102/0x202/0x402/0x802`, each followed by `call sub_4C27` (@`0x4B5F`-`0x4B99`) |
| Each plane stream outputs 16000 bytes | `mov dx,3E80h` (@`0x4C27`, `0x4C9D`), `sub dx,cx` per opcode |
| 99 delta frames | `mov cx,63h` ... `loop loc_4BAE` (@`0x4BAB`, `0x4C0C`) |
| Delta planes 0..3, reading the same plane from the old page | GC index 4 (Read Map Select) = 0/1/2/3 paired with Map Mask 1/2/4/8 (@`0x4BAF`-`0x4C05`). Earlier annotations calling this a raster-op cycle were wrong: index 4 is Read Map Select, not Data Rotate (index 3). |
| Delta "keep" copies the previous frame | `sub_4C99` loads `SI = [2DF2h]` (SCREEN+6, the page `SwapBuffers` just made the displayed one, i.e. the previously decoded frame) and `DI = [2DF4h]` (draw page); "keep" opcodes do `rep movsb` with `DS=ES=A000h` (@`0x4CDA`-`0x4CE2`, `0x4D14`-`0x4D1C`); run/literal opcodes advance `SI` by the same count (`add si,cx`) so the pointers stay aligned |
| Key-frame "keep" writes zeros | `mov al,0; rep stosb` (@`0x4C60`, `0x4C90`) |
| Plane layout = Mode X, 80 bytes per row | `sub_3630`: Chain-4 off, CRTC 0x14/0x17 byte mode, `mov ax,2813h` (Offset = 0x28 -> 80 bytes/row) (@`0x3635`-`0x3658`); pages at VRAM 0 and 0x3E80 (@`0x4B25`/`0x4B2B`) |
| Timing | `sub_4AC3` sets `SwapFlag`, waits for the VBlank ISR (`DoTheAnimVBlankISR` @`0x4ADF`: `SwapBuffers`, CRTC start address from `[2DF2h]`, frame counter `[4508h]++`) to swap, then waits until 4 vblanks have passed: about 17.5 fps at 70 Hz. After the last frame: `CloseFile`, then a 0x46 (70) vblank hold (@`0x4C0E`-`0x4C1E`) |

### Plane-stream opcodes

"keep n" = key frame: write n zero bytes; delta frame: leave n bytes as in the previous frame.

| Bytes | Meaning | Key (`sub_4C27`) | Delta (`sub_4C99`) |
|---|---|---|---|
| `00 n v` | n copies of v (n = 0 writes nothing) | `0x4C2D`-`0x4C3F` | `0x4CA3`-`0x4CB7` |
| `01`..`7F` | that many literal bytes follow | `0x4C41`-`0x4C4F` | `0x4CB9`-`0x4CC9` |
| `81`..`FF` | keep (op - 0x80) | `0x4C88`-`0x4C92` | `0x4D0C`-`0x4D1C` |
| `80 lo hi`, w < 0x8000 | keep w | `0x4C55`-`0x4C64` | `0x4CCF`-`0x4CE4` |
| `80 lo hi`, 0x8000 <= w < 0xC000 | (w - 0x8000) literal bytes follow | `0x4C66`-`0x4C78` | `0x4CE6`-`0x4CFA` |
| `80 lo hi`, w >= 0xC000 | (w - 0xC000) copies of the next byte | `0x4C7A`-`0x4C84` | `0x4CFC`-`0x4D08` |

Termination differs slightly: key-frame streams loop while the counter `!= 0` (`or dx,dx; jne` @`0x4C94`);
delta streams stop when it is `<= 0` (`je`/`js` @`0x4D20`/`0x4D22`). In the real file every stream lands
on exactly 0, and the decoder enforces that.

## Validation against the real file

- Byte accounting: palette 768 bytes + 100 frames = exactly 187860 bytes, 0 left over, with every one
  of the 400 plane streams ending on exactly 16000 bytes. Truncating the file by one byte makes the
  decoder throw. Key frame 30279 bytes; delta frames 12-8539 bytes.
- Opcode use: 5094 runs, 33836 short literals, 1424 extended (`80`), 33738 short keeps.
- Rendered (key frame and frames 1-99, PNG dump): a pre-rendered 3D scene at sunset: green rolling hills,
  purple mountains, a glowing sun. Lemmings stand in the basket of a hot-air balloon at left. Over frames
  18-56 the balloon rises and drifts off to the upper right. Frames 57-62 are static. From frame 63 a lone
  small figure casting a long shadow moves across the hill from the left (frames 63-99). Colors are
  natural with the palette used as-is, which settles the old palette question.
- **Picture width:** all picture content sits in the left 160 columns (plane bytes 0-39 of each 80-byte
  row). The right 160 columns are always palette index 0 or 32, both black (zero in the key frame; frame 1
  fills plane bytes 49-79 with 32 via `keep 49, run 31 x 0x20` per row; frames 18 and 60 toggle it).
  Nothing in `DO_THE_ANIM`/`sub_3630` sets pixel doubling (Sequencer Clocking Mode or Attribute Mode
  Control). So, per this code, the picture appears in the left half of a normal 320x200 Mode-X screen.
  Display state inherited from earlier code could only be confirmed at runtime; no other write to these
  registers was found. The decoder returns full 320x200 frames, as VRAM holds them.

## History (superseded investigation)

Before the player was found, the file was analysed from bytes alone:

- The 768-byte palette was identified correctly (6-bit range, smooth 16-entry ramps).
- The rest was read as `00 count value` escapes plus single-byte literals and reshaped as one tall
  320-wide image (~856 rows). That model "consumed the file exactly", but only because every non-zero
  byte counted as a one-byte literal, so the exact fit proved nothing. It decoded control bytes as pixels,
  which explains the "implausible per-pixel color noise" that was blamed on the palette. A PackBits
  variant, BGR order and planar RGB palette layouts were also tried and rejected. None of these were
  needed once the real opcode set and plane/frame structure were read from `DO_THE_ANIM`.
- The guess that this was the intro's background art was wrong. It is the end-of-game animation.
