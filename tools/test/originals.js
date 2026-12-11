import { createHash } from 'node:crypto'

// SHA-256 of the shipped kernel and overlay modules, recorded 2026-12-10.
// Every rebuild step in docs/lemmings_2_toolchain_and_decompilation_plan.md
// (round trips now, re-assembled sources later) is judged against these exact
// bytes - if this test fails, the game files themselves changed, and no rebuild
// result is meaningful until that's understood.
export const ORIGINAL_SHA256 = {
  'L2.EXE': '94ef5d90d8c622ebc6b6596e0a665ada5135f5255e7e8004505cee597d95b42a',
  'AUTORUN.RKO': '49579d828f0605a8f171b317cc0bdadea80223f48f4224ee696e309912bf85d9',
  'TEXT.RKO': '5f81fee85bdac8f2ad2defd0b988c5ea7dcaa983245b98223b71308ef38d7cfd',
  'BOBS256.RKO': '3c95683fc97832ae5a2973b03e5dd5523c787dcc2f64535f8a4338ba795aed61',
  'LOAD.RKO': '246e177e8035f2dd4d6d12818ba23df2ec584a604e717c95c0f60bb6b0bbe732',
  'GAL.RKO': '9ef07f6469f2975fdba245bddfb8cffa373e49b4b7fb11730b38f40399f6c8f5',
  'VGA.RKO': 'c18f839d66c7755461381fa6b4c4a0ace6d4bea729bc37ca6c665b61c2796866',
  'PROCESS.RKO': 'fe84176acd4f1f27f2c11c7d5c4393269bf8c7c4a6d8de3c5e5f9151a787e27e',
  'L2.RKO': '83c1aa3b6a41eeb96d2f9b16165830655631a6d93ae51cbc0688192978108d67',
}

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
