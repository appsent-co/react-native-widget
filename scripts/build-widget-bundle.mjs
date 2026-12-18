// Monorepo build script for the PRESERVED bare harness widget (example).
//
// The reusable bundler now lives in the published package
// (packages/react-native-widget/bundler.mjs) so consumers and the Expo example
// use the exact bundler the framework is tested with. This file is the monorepo's
// own composition: it wires that bundler to the example entry + output paths,
// owns the one-shot CLI (`node scripts/build-widget-bundle.mjs`), and re-exports
// the bundler surface (plus the monorepo-only ISLAND_EXTERNALS) for the test suite
// and the fixture generator, which still import from here.

import { build } from 'esbuild';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';

import {
  bundleOptions as pkgBundleOptions,
  devBundleOptions as pkgDevBundleOptions,
  watchWidgetBundle,
  islandGuardPlugin,
  imageAssetPlugin,
  imageDimensions,
  patchHermesInterop,
  compileWidgetHbc,
  compileWidgetHbcFromSource,
  resolveHermesc,
  HBC_MAGIC,
} from '../packages/react-native-widget/bundler.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const r = (p) => resolve(root, p);

// The canonical example widget the headless/loader/island/conformance tests
// validate. (The Expo `example/` also builds its own embedded copy via
// example/scripts/build-widget.mjs for prebuild; this is the monorepo test path.)
export const OUTFILE = r('example/android/app/src/main/assets/widget.bundle.js');
// The same bundle ships to iOS: the headless Hermes host evaluates identical bytes
// on both platforms, so keep them in lockstep from one build.
export const OUTFILE_IOS = r('example/ios/Resources/widget.bundle.js');

/** The widget entry the monorepo build + tests default to. */
const OUTFILE_ENTRY = r('example/widget/index.tsx');

/** The import specifiers + source paths that constitute the APP island and must
 *  never enter the widget bundle. Exported so the island lint can self-check. The
 *  guard itself (islandGuardPlugin) matches by regex and lives in the package; this
 *  list is the lint's expectation, which references the monorepo source layout. */
export const ISLAND_EXTERNALS = [
  '@appsent-co/react-native-widget/app',
  r('packages/react-native-widget/src/widgetCenter.ts'),
  r('packages/react-native-widget/src/NativeReactWidgetCenter.ts'),
  r('packages/react-native-widget/src/app.ts'),
  r('packages/react-native-widget/src/hotReload.ts'),
];

/** `bundleOptions` bound to the example entry + repo working dir. Tests pass
 *  their own `entryPoints`/`write` overrides; those win over the defaults. */
export function bundleOptions(overrides = {}) {
  return pkgBundleOptions({ entry: OUTFILE_ENTRY, projectRoot: root, outfile: OUTFILE, ...overrides });
}

/** DEV variant of {@link bundleOptions} (same example binding). */
export function devBundleOptions(overrides = {}) {
  return pkgDevBundleOptions({ entry: OUTFILE_ENTRY, projectRoot: root, outfile: OUTFILE, ...overrides });
}

// Re-export the rest of the bundler surface unchanged so existing importers
// (tests, fixtures) keep importing from this module.
export {
  watchWidgetBundle,
  islandGuardPlugin,
  imageAssetPlugin,
  imageDimensions,
  patchHermesInterop,
  compileWidgetHbc,
  compileWidgetHbcFromSource,
  resolveHermesc,
  HBC_MAGIC,
};

async function main() {
  const result = await build(bundleOptions({ write: false, logLevel: 'info' }));
  const patched = patchHermesInterop(result.outputFiles[0].text);
  for (const out of [OUTFILE, OUTFILE_IOS]) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, patched);
    rmSync(resolve(dirname(out), 'widget.hbc'), { force: true });
    const kb = (statSync(out).size / 1024).toFixed(1);
    // eslint-disable-next-line no-console
    console.log(`✅ widget bundle -> ${out} (${kb} KB)`);
  }
}

// Run only when invoked directly (`node scripts/build-widget-bundle.mjs`), not
// when imported by a test/fixture generator. One-shot build of the embedded
// example bundle; the live watch+serve dev loop is owned by Metro now
// (packages/react-native-widget/metroDevServer.mjs via withWidget).
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
