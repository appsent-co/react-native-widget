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
import { mkdirSync, statSync, writeFileSync } from 'node:fs';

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

  // The DEFAULT ships .js SOURCE: the host's full Hermes compiles it at load, so
  // there is no hermesc↔runtime bytecode-version coupling — that is why the
  // shared bundler ships source (see scripts/build-widget-bundle.mjs).
  //
  // `--hbc` is OPT-IN bytecode precompile. It is version-fragile: Hermes runs an
  // .hbc only if its bytecode version EXACTLY matches the linked runtime. The
  // react-native-bundled hermesc emitted bytecode v96 here, but the runtime this
  // example links expects a different version (e.g. v99), so the embedded .hbc was
  // REJECTED and widgets rendered empty ("Loading…"). Do NOT enable --hbc until
  // you have compiled with the hermesc that matches your app's Hermes (the one in
  // the installed hermes-engine iOS pod / hermes-android) and verified the widget
  // renders on-device. The native resolvers prefer widget.hbc when present and
  // fall back to widget.bundle.js when absent.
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

// This is a ONE-SHOT build of the embedded bundle (run by `prebuild`). The live
// edit→home-screen hot-reload loop is owned by Metro now: `expo start` watches
// `widget/index.tsx` and serves the freshest bundle on Metro's own port via
// example/metro.config.js → scripts/metroWidgetDevServer.mjs (no separate
// `watch:widget` process / port). `--hbc` opts into the version-fragile embedded
// bytecode precompile (see main()).
const argv = process.argv.slice(2);
await main({ emitHbc: argv.includes('--hbc') });
