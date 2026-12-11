#!/bin/sh
# Builds JWasm (MASM-compatible assembler) for macOS from the source cloned in ./jwasm.
# Phase A item 4 of docs/lemmings_2_toolchain_and_decompilation_plan.md.
#
# Source: https://github.com/Baron-von-Riedesel/JWasm
# Pinned commit (cloned 2026-12-10): b2d472062b3f588060b94ac21507558f62791e02 (JWasm v2.22)
#   git clone https://github.com/Baron-von-Riedesel/JWasm.git jwasm
#   git -C jwasm checkout b2d472062b3f588060b94ac21507558f62791e02
#
# Two macOS adjustments, no edits to JWasm's own source:
#   - jwasm-macos-shim/malloc.h: macOS has no <malloc.h>; the shim includes <stdlib.h>.
#   - The makefile's link step passes GNU ld's -Map option, which Apple's linker rejects,
#     so the final link is done here directly.
# Output: jwasm/build/GccUnixR/jwasm
set -e
cd "$(dirname "$0")/jwasm"
# Compiles every object; the makefile's own link step then fails on -Map (expected).
make -f GccUnix.mak CC=cc inc_dirs="-Isrc/H -I../jwasm-macos-shim" -j8 >/dev/null 2>&1 || true
cd build/GccUnixR
cc main.o $(ls *.o | grep -v '^main\.o$') -o jwasm
./jwasm </dev/null 2>&1 | head -1
