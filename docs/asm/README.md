# `docs/asm/` - annotations for the disassembly pipeline

The disassembler (`tools/disasm/`) turns `game/L2.EXE` and the eight `.RKO` modules into
assembly source in `asm/`, which re-assembles byte-identically. What it knows about each module
comes from two files here:

| File | Written by | Edit by hand? |
|---|---|---|
| `<MODULE>.annotations.json` | `tools/ghidra/ExportAnnotations.java` (Ghidra export) | No - regenerated |
| `<MODULE>.manual.json` | People (Phase B/C work) | Yes |
| `<MODULE>.manual.<part>.json` | People working on one module in parallel | Yes |

`MODULE` is one of `L2.EXE`, `AUTORUN`, `TEXT`, `LOAD`, `BOBS256`, `GAL`, `VGA`, `PROCESS`, `L2`.
Manual annotations take precedence over the Ghidra export. Part files are merged after the base
file in file-name order; a later file's name for an offset wins.

## Workflow

```
node tools/disasm/coverage.js PROCESS --section code --min 16   # what's still unknown, table candidates
# edit docs/asm/PROCESS.manual.json
node tools/disasm/build.js PROCESS                              # must print IDENTICAL; regenerates asm/PROCESS.asm
node tools/disasm/progress.js PROCESS --list                    # unnamed routines, routines without a header
```

`build.js` prints, per section, the share of bytes classified as code, declared data,
unconfirmed Ghidra data (`ghidra-data`) and `unknown`. Phase B is done for a section when
`unknown` and `ghidra-data` are both 0, with every byte justified.

The rebuild is byte-exact whatever the annotations say: anything that doesn't re-encode
identically falls back to `db`. So a wrong annotation never breaks the build, it just produces
wrong-looking source - which is why every declaration needs evidence (see "Rules").

## Sections

- `.RKO` modules: `code` (the private code+data blob) and `shared` (the shared chunk, data only).
- `L2.EXE`: `image` (the MZ load image: code segment at 0, data segment at 0x1EE0).

Offsets are module-relative byte offsets into that section's blob, as numbers or `"0x..."` strings.

## `<MODULE>.manual.json` format

```json
{
  "module": "PROCESS",
  "sections": {
    "code": {
      "code":     [ { "offset": "0x3B67", "name": "LemmState23", "kind": "entry", "comment": "why this is code" } ],
      "data":     [ { "offset": "0x482", "type": "jumptable", "count": 14, "name": "CollisionClassJumpTable", "comment": "evidence" } ],
      "labels":   [ { "offset": "0x500", "name": "SomeLabel" } ],
      "comments": [ { "offset": "0x47D", "text": "comment placed before this line" } ],
      "noReturn": [ "0x1234" ],
      "endsFlow": [ "0x1B5E" ],
      "suppress": [ "0x641" ]
    },
    "shared": {
      "data": [ { "offset": "0x29A", "type": "jumptable", "count": 54, "targetSection": "code", "name": "LemmStateDispatchTable" } ]
    }
  }
}
```

- **`code`**: extra entry points, names, and routine headers. A `comment` on a code entry is the
  routine's header and replaces Ghidra's comments at that offset. Traversal starts here and follows control flow. `kind` is `entry`
  (a routine; default) or `jump` (a branch target inside a routine). A code entry inside an
  unconfirmed Ghidra data range removes that range.
- **`data`**: typed data. Ghidra function entries and labels inside a declared item are dropped.
  `type` is one of:
  - `bytes` - raw bytes (`length`).
  - `string` - text; printable runs are written as quoted strings (`length` includes terminators).
  - `words` - 16-bit values (`count` or `length`).
  - `jumptable` / `calltable` - 16-bit offsets of code; every entry becomes a code entry (`jump`
    or routine). Optional `targetSection` (default: this section) for tables in a shared chunk
    pointing into the code blob, and `targetBase` if stored values are `target + base`.
  - `pointers` - 16-bit offsets of data in this section; written as label names.
  - `padding` - filler bytes.
  - `farpointers` - ptr16:16 values (offset word, segment word; `count` pointers). With `entryKind`
    (`entry` or `jump`) the offsets are code entries in `targetSection`; offsets into this section
    are written as labels, into another section as numbers with the target's name in a comment.
  - `records` - an array of `count` records, written one field per line with a
    `; Name[i].field` comment. `fields`: `[{ "name": "x", "type": "word" }, ...]` with `type` one of
    `byte`, `word`, `dword`, `far` (offset+segment), `bytes` or `string` (both with `size`; long
    fields are split into 16-byte lines). A `word` field with `"pointer": true` is written as a label (or names its target in another
    section, `targetSection`). A `word` or `far` field with `entryKind` declares its
    offset as a code entry, like `farpointers`. `recordSize` (optional) may exceed the fields'
    total; the rest of each record is written as bytes.
  `name` labels the start; `comment` goes above it.
- **`labels`**: names without changing classification.
- **`dropComments`**: offsets whose Ghidra comments, and comments and headers from earlier files, are
  removed. A data item in a later file at the same offset as an earlier one replaces it (to retype
  a table as `records`, for example).
- **`comments`**: free comments placed above the line at that offset.
- **`noReturn`**: routines that never return, so traversal doesn't decode the bytes after a call
  to them as code.
- **`endsFlow`**: instruction offsets after which execution never continues (e.g. `int 21h` with
  `AH=4Ch`), so traversal stops there.
- **`suppress`**: offsets of stale Ghidra symbols to ignore: a function or label at that offset, or
  the Ghidra data run containing it.

Automatic behaviour worth knowing:
- Ghidra data items are merged into contiguous runs; a run is dropped as a whole if any entry point
  (manual code entry, table target, export) lands in it.
- Direct far calls/jumps into the same blob are followed: in a `.RKO` code blob when the segment word
  has a simple relocation storing the module's own code segment, in `L2.EXE` when it has an MZ
  relocation and holds segment 0.
- An export lying inside a declared data item is a data export: it names the item, it isn't code.
- Labels inside declared data split the item, so `pointers`/tables can name them.

## Shared structures (`structs.json`, `structs.<part>.json`)

Structures used by more than one routine or module are defined once and rendered into
`asm/structs.inc` (MASM `struc`), which every generated module includes:

```json
{ "structs": { "Lemming": { "size": "0x42", "comment": "...",
    "fields": [ { "name": "x", "offset": "0x00", "type": "word", "comment": "..." } ] } } }
```

Field `type` is `byte`, `word`, `dword`, `far`, or `bytes`/`string` (with `size`); fields may not overlap,
gaps become padding, names may not be MASM reserved words (`c`, `name`, `type`, `size`, ...). A
struct is defined in exactly one file; part files let several people own different structs.

Using them:
- **`structRefs`** (code sections): `{ "from": "0x253", "to": "0x3ED", "reg": "si", "struct": "Lemming" }`
  - inside code offsets from..to (inclusive), a memory operand whose only register is `reg` is
  written `[si+Lemming.state]` (or `Lemming.flags+1h` inside a field). Relocated displacements are
  left alone. Ranges are per routine or per register lifetime; the first matching entry wins. A plain
  `[reg]` is written as the field at offset 0 unless the entry has `"bare": false` (pointer walks).
- **`records` with `"struct": "Name"`** takes its fields from the struct.

`progress.js`'s struct-ops column counts single-register memory operands with a positive
displacement, and how many of them are written as struct fields (stack frames and table indexing
count too, so 100% is not the goal).

## Routine headers (Phase C)

A routine header is the `comment` of a `code` entry at the routine's offset. Write it from the code,
in this shape:

```
<Name>: one-line purpose.
In: AX = ..., DS:SI -> ... | Out: CF set on error, AX = ... | Destroys: BX, CX, ES
Details: how it works, tables it reads, notable behaviour, callers if few. Evidence offsets in hex.
```

`progress.js` counts a routine as named when its name isn't a placeholder (`sub_`, `loc_`, `FUN_`),
and as having a header when any comment sits at its offset.

## Rules

- Every `code` entry and `data` item needs evidence, recorded in its `comment`: the instruction
  that dispatches through a table plus the bound check that gives its `count`; the code that
  reads a string or table; a relocation (simple relocations in a code blob mark words that hold
  module offsets, i.e. pointers); an export; a confirmed finding in
  `docs/lemmings_2_exe_rko_analysis_plan.md`.
- Leave bytes `unknown` rather than guess. A wrong declaration is worse than an honest gap.
- Prefer original names (exports, `docs/` findings) over invented ones; invented names are
  descriptive (`CollisionClassJumpTable`), never `table1`.
