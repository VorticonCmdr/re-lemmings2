# Music asset naming convention (`upgrade/<pack>/music/`)

This describes the file layout the **Amiga** and **MP3** music engines
(`src/musicManager.js`) expect under each gamedata pack's own
`upgrade/<pack>/music/` directory — what to name a file so the game
actually finds and plays it. See `src/musicManager.js`'s own file comment
for how the four engines (AdLib/Amiga/MP3/Tandy) relate to each other; this
file is just the naming contract for the two file-based ones. **Tandy**
(`src/tandyAudioEngine.js`) needs no naming convention here at all — like
AdLib, it's live-decoded straight from gamedata (each pack's own
TANDYSND.DAT) rather than pre-rendered asset files; see that file's own
header comment and `docs/SOUND_FORMAT.md` for the format. All 6 packs are
playable — their TANDYSND.DAT files are 3 distinct compiled driver
binaries (`lemmings` alone; `oh-no-more-lemmings`/`HLemm94` share one;
`HLemm93`/`xmaslem91`/`xmaslem92` share another), each independently
reverse-engineered (`docs/SOUND_FORMAT.md` §12) with its own address/table
constants in `src/tandyAudioEngine.js`'s `VARIANTS`, keyed by decompressed
byte length — a pack whose TANDYSND.DAT matches none of the 3 known
variants still reports 0 Tandy tracks and falls back to the shared `.mod`
rotation, same as AdLib/MP3 already do for a pack with no resolvable data
of their own.

## The short version

For a given pack, put one `track-NN.mod` and/or one `track-NN.mp3` per real
AdLib track that pack has, numbered from `00`:

```
upgrade/<pack>/music/track-00.mod
upgrade/<pack>/music/track-00.mp3
upgrade/<pack>/music/track-01.mod
upgrade/<pack>/music/track-01.mp3
...
upgrade/<pack>/music/track-<N-1>.mod
upgrade/<pack>/music/track-<N-1>.mp3
```

- `NN` is **zero-padded to 2 digits** (`00`, `01`, ... `19`, not `0`/`1`/`19`).
- `N` (the track count) is **that pack's own real number of AdLib music
  tracks**, i.e. exactly what `src/gamedataMusicPlayer.js`'s
  `getTrackCount(pack)` returns for it — the same count the **AdLib** engine
  already plays through. This is the "1:1 mapping to AdLib": track index
  5 under Amiga/MP3 is meant to be the same tune as the AdLib engine's own
  track index 5, just a different playback source for it.
- Track index `0` doubles as the main-menu intro tune for that pack, for
  Amiga/MP3 exactly like AdLib already does (see below) — no separate
  "intro" file needed.

## Real track counts, per pack (checked directly against each pack's
own `gamedata/<pack>/ADLIB.DAT` via `getTrackCount()`)

| Pack | `upgrade/<pack>/music/` | Track count | `.mod` | `.mp3` |
| --- | --- | --- | --- | --- |
| `lemmings` | `upgrade/lemmings/music/` | 20 | done (`track-00` .. `track-19`) | done (`track-00` .. `track-19`) |
| `oh-no-more-lemmings` | `upgrade/oh-no-more-lemmings/music/` | 6 | done (`track-00` .. `track-05`) | done (`track-00` .. `track-05`; 9 extra unmapped `track-06`..`track-14` files also sit alongside them — see below) |
| `HLemm93` | `upgrade/HLemm93/music/` | 3 | done (`track-00` .. `track-02`) | 2 of 3 (`track-00`, `track-01`; `track-02`/kw not sourced yet) |
| `HLemm94` | `upgrade/HLemm94/music/` | 6 | done (`track-00` .. `track-05`) | 5 of 6 (`track-00`..`track-04`; `track-05` (kw, doubled) not sourced yet) |
| `xmaslem91` | `upgrade/xmaslem91/music/` | 3 | done (`track-00` .. `track-02`) | done (`track-00` .. `track-02`) |
| `xmaslem92` | `upgrade/xmaslem92/music/` | 3 | done (`track-00` .. `track-02`) | done (`track-00` .. `track-02`) |
| `2-player` | `upgrade/2-player/music/` | — | none (see below) | none (see below) |

### `.mp3` sourcing notes (2026-07-19, updated 2026-07-20)

A user-sourced MP3 batch (a Lemmings CD-i/3DO soundtrack rip for
`lemmings`, and a handful of individually-named Xmas tunes for
`HLemm93`/`HLemm94`/`xmaslem91`/`xmaslem92`) was matched to the table
above by filename/title against the known `.mod` source tune names —
19 of 21 `lemmings` files and both Xmas tunes matched unambiguously by
exact title. The 2 remaining `lemmings` files with no title match
(kept as `unresolved-one-way-or-another.mp3` and
`unresolved-dance-of-the-little-swans.mp3` while unconfirmed) have
since been listened to and renamed into their real slots:
`unresolved-dance-of-the-little-swans.mp3` → `track-00.mp3` (`intro.mod`,
the main menu theme) and `unresolved-one-way-or-another.mp3` →
`track-13.mp3` (`lemming2.mod`, "Miners and Climbers"). No
`unresolved-*.mp3` files remain in the tree.

- **`HLemm93`'s bonus `unresolved-frosty-the-snowman.mp3`** (not one of
  `HLemm93`'s own 3 verified real AdLib tracks) was reassigned as
  `HLemm94/music/track-02.mp3` (`HLemm94`'s own kw/Good King Wenceslas
  slot) rather than kept as an unused bonus file — this fills one of
  the `kw` gaps noted below, but wasn't independently re-verified by
  title match the way the rest of this table's entries were.
- **`kw` (Good King Wenceslas)** still has no sourced `.mp3` for
  `HLemm93`'s own `track-02` or `HLemm94`'s doubled `track-05` — not an
  error, just not sourced yet; those specific indices simply aren't
  reachable under the MP3 engine until added (see "What happens if a
  file is missing" below).
- **`oh-no-more-lemmings`**: all 15 files from the sourced batch (no
  filename/ID3 metadata to map them by) were placed into `upgrade/` as
  `track-00.mp3` .. `track-14.mp3` without a confirmed per-tune
  identification — only `track-00`..`track-05` are ever reached by
  playback (`getTrackCount()` returns 6 for this pack, and track
  selection is `0..N-1`), so `track-06`..`track-14` are inert extra
  files, not confirmed to be in tune order, and not part of the
  `track-NN` naming contract's own guarantee.

If a pack's real track count ever changes (e.g. a corrected/updated
`ADLIB.DAT`), the expected file count changes with it — there's no
separately-maintained count to keep in sync, `getTrackCount()` is the single
source of truth both the AdLib engine and this naming scheme read from.

`2-player` has no gamedata pack at all (no `ADLIB.DAT`, no
`RATING_TO_PACK` entry — see `src/gamedataPacks.js`'s own comment), so it
has no real track count and no `track-NN` files are expected there. Its
`upgrade/2-player/music/` directory exists only for consistency with every
other pack; a 2-player level's music (under any of the 3 engines) falls
back to the `lemmings` pack's own legacy rotation pool automatically (see
below) — nothing to add here.

## Current `.mod` mapping

Each `track-NN.mod` below is a plain copy of an existing, previously-sourced
Amiga module (source filenames are each pack's own `upgrade/<pack>/music/`
directory, alongside the `track-NN.mod` copies — nothing was deleted or
renamed, only copied under its new indexed name) — this reflects the DOS
source code's actual AdLib track order, not just an arbitrary pick:

**`lemmings`**

| Index | Source file | Tune |
| --- | --- | --- |
| `track-00` | `intro.mod` | (main menu theme) |
| `track-01` | `cancan.mod` | Galop Infernal |
| `track-02` | `lemming1.mod` | Pachelbel's Canon |
| `track-03` | `tim2.mod` | Smile If You Love Lemmings |
| `track-04` | `tim3.mod` | Lend A Helping Hand |
| `track-05` | `tim4.mod` | Postcard From Lemmingland |
| `track-06` | `tim9.mod` | London Bridge Is Falling Down |
| `track-07` | `tim7.mod` | Turkish March (Rondo Alla Turca) |
| `track-08` | `tim6.mod` | Dance Of The Reed Flutes |
| `track-09` | `tim5.mod` | Mind The Step |
| `track-10` | `tim1.mod` | Rainbow Islands Theme |
| `track-11` | `tim8.mod` | Forest Green (O Little Town Of Bethlehem) |
| `track-12` | `lemming3.mod` | Keep Your Hair On, Mr. Lemming |
| `track-13` | `lemming2.mod` | Miners and Climbers |
| `track-14` | `doggie.mod` | How Much Is That Doggie In The Window |
| `track-15` | `tenlemmings.mod` | Ten Green Bottles (Twang) |
| `track-16` | `mountain.mod` | She'll Be Coming 'Round The Mountain |
| `track-17` | `awesome.mod` | Psygnosis Easter Egg Level Theme |
| `track-18` | `menace.mod` | Psygnosis Easter Egg Level Theme |
| `track-19` | `beastI.mod` | Shadow of the Beast Easter Egg (`beastII.mod` also exists as an alternate cut of the same Easter egg — `beastI.mod` is the preferred one, not used elsewhere in this mapping) |

**`oh-no-more-lemmings`** (DOS uses a slightly reordered sequence of the 6 tunes)

| Index | Source file | Tune |
| --- | --- | --- |
| `track-00` | `tune1.mod` | |
| `track-01` | `tune5.mod` | The Smiling Blues |
| `track-02` | `tune2.mod` | Much Joviality |
| `track-03` | `tune6.mod` | Not At All Serious |
| `track-04` | `tune3.mod` | |
| `track-05` | `tune4.mod` | |

**`HLemm93`**

| Index | Source file | Tune |
| --- | --- | --- |
| `track-00` | `jb.mod` | Jingle Bells |
| `track-01` | `rudi.mod` | Rudolph the Red-Nosed Reindeer |
| `track-02` | `kw.mod` | Good King Wenceslas |

**`HLemm94`** — doubles Holiday 93's own 3-tune pool rather than adding new
tunes (its real AdLib track count is 6, but no 4th/5th/6th tune is known to
exist beyond Holiday 93's three — repeating them is the closest faithful
mapping without inventing content):

| Index | Source file | Tune |
| --- | --- | --- |
| `track-00` | `jb.mod` | Jingle Bells |
| `track-01` | `rudi.mod` | Rudolph the Red-Nosed Reindeer |
| `track-02` | `kw.mod` | Good King Wenceslas |
| `track-03` | `jb.mod` | Jingle Bells (repeat) |
| `track-04` | `rudi.mod` | Rudolph the Red-Nosed Reindeer (repeat) |
| `track-05` | `kw.mod` | Good King Wenceslas (repeat) |

**`xmaslem91`** and **`xmaslem92`** — both demos use exactly Holiday 93's
music set (their source files are byte-identical copies of `HLemm93/music/`'s
own `jb.mod`/`rudi.mod`/`kw.mod`, confirmed via checksum):

| Index | Source file | Tune |
| --- | --- | --- |
| `track-00` | `jb.mod` | Jingle Bells |
| `track-01` | `rudi.mod` | Rudolph the Red-Nosed Reindeer |
| `track-02` | `kw.mod` | Good King Wenceslas |

## Format requirements

- **`.mod`** — a standard Amiga ProTracker module, played back by
  `src/AmigaAudioEngine.js`'s `Protracker` class (the same engine and file
  format `upgrade/lemmings/music/*.mod`'s existing tracks already use —
  open one of those in a tracker/converter if you want a concrete
  reference for what's supported).
- **`.mp3`** — a standard MP3 file, decoded natively by the browser via a
  plain `<audio>` element. Any bitrate/sample rate a browser can play is
  fine.
- Both loop **indefinitely** within a level (`loop = true` on both
  engines) — pick/edit source material that loops cleanly, the same
  expectation the existing `.mod` rotation's tracks already meet.
- A given index doesn't need both formats — `.mod` and `.mp3` are picked by
  two independent engine selections (the "Music Engine" setting), not
  bundled together. Providing only one format for some index is fine; that
  index just won't be reachable under the other engine until you add it
  (see "What happens if a file is missing" below).

## What happens if a file is missing

- If a pack's expected `track-NN` file for the engine currently selected
  doesn't exist yet, that specific random pick fails to load (a 404) and
  the browser console logs `musicManager: failed to load "..." — see
  docs/music-engine-naming.md` — it does **not** silently fall back to a
  different pack's or engine's music. This is deliberate: a track count
  that says a file should exist is a promise this project's own code
  already made (`getTrackCount()`), so a gap should be visible and
  traceable back here, not masked.
- The **only** case that falls back automatically is a rating with **no
  gamedata pack at all** (`2-player`, or an editor custom level/playtest),
  or a real pack whose own track count resolves to 0 under the current
  engine (e.g. a pack whose TANDYSND.DAT matches none of `'tandy'`'s 3
  known driver variants — see `src/tandyAudioEngine.js`'s `VARIANTS`
  comment) — every engine
  (AdLib/Amiga/MP3/Tandy) quietly reuses `src/musicManager.js`'s
  `MUSIC_ROUTES` instead: the `lemmings` pack's own `track-00.mod` as the
  intro, `track-01.mod`..`track-19.mod` as the rotation. `MUSIC_ROUTES`
  used to point at its own distinctly-named file set (`intro.mod`, 17
  differently-named rotation tracks, a handful of level-specific
  overrides) predating this per-pack `track-NN` layout — those files no
  longer exist on disk, which made this fallback path 404 silently; fixed
  by pointing it at the real `track-NN.*` files instead (see that
  constant's own comment for why the level-specific overrides were
  dropped rather than guess-mapped onto specific indices).

## Picking which track plays

Track selection is a uniform random pick across `0..N-1` for a normal
level (matching how the AdLib engine already picks a random track),
except for the main-menu intro, which always uses index `0` — so index 0
plays double duty as both "the intro tune" and one of the ordinary
in-level rotation tracks, exactly like the AdLib engine's own fixed "always
track 0 for the intro" choice already works today (the fallback
`MUSIC_ROUTES` pool is the one exception — its rotation deliberately
excludes index 0/`track-00.mod`, kept solely for the intro, so a normal
level under the fallback pool never randomly repeats the menu theme).
There's no per-level "this level always plays track N" mechanism for
Amiga/MP3/Tandy today — the original DOS level data has no such field.
