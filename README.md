# Lemmings 2: The Tribes - reverse engineering and browser port

**Play it: <https://www.decompile.tools/re-lemmings2/>** (bring your own copy of the game, see below)

This repository takes apart *Lemmings 2: The Tribes* (DOS, Psygnosis 1993) and puts it back together
in the browser:

- **A browser port** that runs the whole game, from the title screen through all 12 tribes. It was
  transcribed from the original machine code, routine by routine, and every part is checked against
  the original code running in an x86 emulator. Real levels run in lockstep with the original for
  thousands of frames.
- **A level editor** whose exported `LEVELnnn.DAT` files the original DOS game loads.
- **An inspector** that shows every data file of the game: tribe styles, sprites, levels, screens,
  scripts and music.
- **Documentation** of every binary file format, plus a byte-identical, re-assemblable disassembly of
  `L2.EXE` and its eight `.RKO` modules.

## Bring your own game

No game files are included or hosted. Each page asks for your copy of **Lemmings 2: The Tribes for
DOS**: drop its ZIP or its folder on the page. The files stay in your browser (IndexedDB) and are
never uploaded. The released ZIP works as it is.

## The port

- The whole game: title screen, menus, tribe map, all 120 levels, practice, medals, save slots and
  endings, with AdLib or Sound Blaster sound produced by the game's own sound drivers.
- Single levels, opened from a visual picker or a link (`?level=N`), with:

  | Key | Action |
  |---|---|
  | F9 / F10 | quick save / quick load |
  | Backspace (hold) | rewind |
  | Tab (hold) | fast forward |
  | `.` / `,` | one frame forward / back |
  | `` ` `` | debug overlays (terrain, steel, trigger areas, lemming states) |

  Replays can be shared as links or as `.l2r` files.
- Mouse, keyboard (remappable, US or German layout), touch, and gamepad.

## The level editor

- Paint terrain with each tribe's ready-made pieces and tiles: foreground, background or steel.
- Place entrances, exits, traps and other objects, and set the time, release rate and skills.
- Checks every limit of the game, and runs the game's own level setup in the background to catch
  levels that would hang it.
- Unlimited undo; levels are saved in the browser as you edit.
- Test play in the port with one click.
- Export a `LEVELnnn.DAT` for any slot, a ZIP of several levels, or a complete patched game ZIP ready
  for DOSBox.

The original game loads these files: `tools/test/game/l2/custom-level.test.js` runs a level built
from scratch through the original code in the emulator.

## Running it locally

Requires Node.js 20 or later.

```sh
npm install
npm run dev      # opens the inspector at http://localhost:5173/tools/index.html
npm test         # about 2,600 tests
```

The pages are `tools/index.html` (inspector), `tools/game/index.html` (port) and
`tools/editor/index.html` (level editor). Put your game files in a `game/` folder at the repository
root (it is in `.gitignore`), or load them in the browser. Most tests need `game/`, because they run
against the real files rather than fixtures.

`npx vite build` builds the static site into `dist/`. It refuses to run while `game/` is present, so
that no game files end up in the build. The GitHub Pages workflow
(`.github/workflows/pages.yml`) builds from a clean checkout on every push to `main`.

## Repository layout

| Path | Contents |
|---|---|
| `tools/src/lib/` | DOM-free readers and writers for every file format (GSCM, IFF, styles, levels, sprites, palettes, `.RKO` modules, save files, audio drivers) |
| `tools/src/game/` | The port: the transcribed game modules (`l2/`, `lemmings/`, `vga/`, `gal/`, `frontend/`), platform layer (sound, input), player shell |
| `tools/src/editor/` | The level editor |
| `tools/src/ui/` | The inspector and the shared design system |
| `tools/test/` | Vitest suite: format round trips on the real files and differential tests against the original code in the emulator (`tools/src/lib/x86/`) |
| `tools/disasm/` | Disassembly pipeline: `node tools/disasm/build.js` regenerates `asm/` and checks a byte-identical rebuild |
| `asm/` | Generated, re-assemblable disassembly of `L2.EXE` and the `.RKO` modules |
| `docs/` | File format documentation, the decompilation and port plans, and analysis notes |

## Documentation

- File formats: `docs/lemmings_2_*_file_format_*.txt` and `docs/Lemmings 2 File Formats.html`
  (community documentation), with corrections listed in `CLAUDE.md`.
- `docs/lemmings_2_exe_rko_analysis_plan.md`: how `L2.EXE` and the `.RKO` modules work.
- `docs/lemmings_2_toolchain_and_decompilation_plan.md`: the disassembly and transcription method.
- `docs/lemmings_2_html_port_plan.md`: the port's architecture.
- `docs/lemmings_2_audio_driver_notes.md`: the sound drivers.

## License

The project's own code and documentation are under the [MIT License](LICENSE). Not covered:

- the community file-format documentation in `docs/` by other authors (`Lemmings 2 File
  Formats.html` and the `lemmings_2_*_file_format_*` `.txt`/`.cpp` files), which keeps its authors'
  terms;
- `asm/`, which is generated from the original game's executables, and the game itself.

## Legal

This is a fan project for preservation and study, not affiliated with Psygnosis, Sony or any rights
holder. *Lemmings* is a trademark of its owners. The repository contains no game data; you need your
own copy of the game.
