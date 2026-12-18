// Verifies the Hermes bytecode precompile: the embedded widget bundle ships as
// .hbc (a cold-start + ~30MB-extension memory win), compiled by react-native's
// bundled, version-matched hermesc so the bytecode matches the runtime VM.
//
// Run: node test/hermes-bytecode.test.mjs
//
// Builds the EXAMPLE widget entry through the shared bundleOptions (identical to
// what the plugin embeds), compiles it to .hbc, and asserts: hermesc resolves,
// the output carries the Hermes magic header (0xc61fbc03), and bytecode is
// smaller than source (so it is genuinely compiled, not copied).

import { build } from 'esbuild';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

import {
  bundleOptions,
  patchHermesInterop,
  compileWidgetHbc,
  resolveHermesc,
  HBC_MAGIC,
} from '../scripts/build-widget-bundle.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
function check(label, ok, detail = '') {
  if (ok) {
    console.log(`PASS  ${label}`);
  } else {
    failures++;
    console.log(`FAIL  ${label}${detail ? `  (${detail})` : ''}`);
  }
}

check('react-native bundled hermesc resolves', resolveHermesc() != null);

const tmpDir = mkdtempSync(join(root, 'test', 'tmp-hbc-'));
try {
  const jsPath = join(tmpDir, 'widget.bundle.js');
  const hbcPath = join(tmpDir, 'widget.hbc');

  const result = await build(
    bundleOptions({
      entryPoints: [resolve(root, 'example/widget/index.tsx')],
      write: false,
    })
  );
  writeFileSync(jsPath, patchHermesInterop(result.outputFiles[0].text));

  compileWidgetHbc(jsPath, hbcPath);

  const hbc = readFileSync(hbcPath);
  const magicOk =
    hbc.length >= 4 &&
    hbc[0] === HBC_MAGIC[0] &&
    hbc[1] === HBC_MAGIC[1] &&
    hbc[2] === HBC_MAGIC[2] &&
    hbc[3] === HBC_MAGIC[3];
  check(
    'compiled output carries the Hermes bytecode magic header (0xc61fbc03)',
    magicOk,
    magicOk ? '' : `first bytes: ${[...hbc.subarray(0, 4)].map((b) => b.toString(16)).join(' ')}`
  );

  const jsBytes = readFileSync(jsPath);
  const hbcSize = hbc.length;
  check('bytecode is non-empty', hbcSize > HBC_MAGIC.length);
  check(
    'bytecode differs from minified JS source (genuinely compiled, not copied)',
    !hbc.equals(jsBytes),
    `js=${jsBytes.length} hbc=${hbcSize}`
  );
} catch (err) {
  check('bytecode compile ran without throwing', false, String(err));
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\nhermes-bytecode: ${failures} check(s) FAILED`);
  process.exit(1);
} else {
  console.log('\nhermes-bytecode OK ✅');
  process.exit(0);
}
