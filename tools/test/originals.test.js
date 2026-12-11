import { describe, it, expect } from 'vitest'
import { readAsset } from './testutil.js'
import { ORIGINAL_SHA256, sha256 } from './originals.js'

describe('original executables are unchanged', () => {
  it.each(Object.entries(ORIGINAL_SHA256))('%s matches its recorded SHA-256', (file, hash) => {
    expect(sha256(readAsset(file))).toBe(hash)
  })
})
