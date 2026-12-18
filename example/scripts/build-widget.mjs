// Use only the published bundler API so this script also works outside the workspace.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';

import {
  bundleOptions,
  patchHermesInterop,
  compileWidgetHbc,
} from '@appsent-co/react-native-widget/bundler';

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
      entry: ENTRY,
      projectRoot: exampleRoot,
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
    compileWidgetHbc(OUTFILE, HBC_OUTFILE, exampleRoot);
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
