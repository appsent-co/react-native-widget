// Build the Expo example's widget JS into the single file the native Hermes
// host evaluates. This reuses the root build's shared `bundleOptions()` (so the
// esbuild config — island guard, async-await lowering, react alias, banners —
// is byte-for-byte identical to what the headless tests validate) and only
// overrides the entry/outfile to point at THIS example. `patchHermesInterop`
// applies the same Hermes 0.14 for-of/let interop fix. The plugin copies the
// output into the iOS synchronized target dir and the Android assets at prebuild.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';

import {
  bundleOptions,
  patchHermesInterop,
  compileWidgetHbc,
} from '../../scripts/build-widget-bundle.mjs';

// <repo>/example/scripts/build-widget.mjs → exampleRoot = <repo>/example.
const here = dirname(fileURLToPath(import.meta.url));
const exampleRoot = resolve(here, '..');
const r = (p) => resolve(exampleRoot, p);

const ENTRY = r('widget/index.tsx');
const OUTFILE = r('widget/dist/widget.bundle.js');
const HBC_OUTFILE = r('widget/dist/widget.hbc');

async function main({ emitHbc = false } = {}) {
  const result = await build(
    bundleOptions({
      entryPoints: [ENTRY],
      outfile: OUTFILE,
      write: false,
      logLevel: 'info',
    })
  );
  const patched = patchHermesInterop(result.outputFiles[0].text);
  mkdirSync(dirname(OUTFILE), { recursive: true });
  writeFileSync(OUTFILE, patched);
  const jsKb = (statSync(OUTFILE).size / 1024).toFixed(1);

  // Native hosts prefer bytecode. Never pair new source with old bytecode.
  rmSync(HBC_OUTFILE, { force: true });
  if (emitHbc) {
    compileWidgetHbc(OUTFILE, HBC_OUTFILE);
    const hbcKb = (statSync(HBC_OUTFILE).size / 1024).toFixed(1);
    // eslint-disable-next-line no-console
    console.log(
      `✅ widget bundle -> ${OUTFILE} (${jsKb} KB) + widget.hbc (${hbcKb} KB)\n` +
        '⚠️  --hbc is version-fragile; verify the .hbc loads on-device for YOUR Hermes runtime.'
    );
  } else {
    // eslint-disable-next-line no-console
    console.log(`✅ widget bundle -> ${OUTFILE} (${jsKb} KB)`);
  }
}

const argv = process.argv.slice(2);
await main({ emitHbc: argv.includes('--hbc') });
