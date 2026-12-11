/**
 * Node-only driver for the project-local JWasm build (tools/third_party/build-jwasm.sh).
 * Phase A of docs/lemmings_2_toolchain_and_decompilation_plan.md.
 *
 * `assemble(source)` assembles one MASM-syntax source file to a flat binary (`-bin`)
 * and returns the bytes plus a map of "tagged" source lines to the offset JWasm placed
 * them at. The emitter (emit.js) ends every line it wants to verify with a comment tag
 * `;@<id>`; JWasm's listing echoes source text, so the tag identifies the line there.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

export const JWASM_PATH = fileURLToPath(new URL('../third_party/jwasm/build/GccUnixR/jwasm', import.meta.url))

export const jwasmAvailable = () => existsSync(JWASM_PATH)

/**
 * @param {string} source
 * @returns {{ ok: boolean, bin: Uint8Array|null, tags: Map<string, number>, messages: string }}
 *   tags: tag id -> offset JWasm assigned to that line.
 */
export function assemble(source, { files = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'l2asm-'))
  try {
    const asm = join(dir, 'm.asm')
    const out = join(dir, 'm.bin')
    const lst = join(dir, 'm.lst')
    writeFileSync(asm, source)
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
    let messages = ''
    try {
      messages = execFileSync(JWASM_PATH, ['-nologo', '-bin', `-Fo${out}`, `-Fl${lst}`, '-Sn', asm], {
        input: '',
        encoding: 'latin1',
        maxBuffer: 64 << 20,
      })
    } catch (e) {
      messages = String(e.stdout ?? '') + String(e.stderr ?? '')
    }
    const ok = existsSync(out) && !/\berror\b/i.test(messages.replace(/0 errors/g, ''))
    const bin = existsSync(out) ? new Uint8Array(readFileSync(out)) : null
    const tags = new Map()
    if (existsSync(lst)) {
      for (const line of readFileSync(lst, 'latin1').split(/\r?\n/)) {
        const m = line.match(/^([0-9A-F]{4,8})\b.*;@(\w+)\s*$/)
        if (m && !tags.has(m[2])) tags.set(m[2], parseInt(m[1], 16))
      }
    }
    return { ok, bin, tags, messages }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
