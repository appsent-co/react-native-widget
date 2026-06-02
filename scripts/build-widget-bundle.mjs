// Bundle the example widget JS into a single file the native Hermes host
// evaluates. We deliberately use esbuild (not Metro): the renderer has no
// React Native dependency, so a plain IIFE bundle of `react` +
// `react-reconciler` + our renderer is far leaner and has no Metro/CLI
// surface. Output is JS *source* — Hermes evaluates source directly, which
// keeps the hermesc bytecode-version match off the critical path (a `.hbc`
// precompile is a later cold-boot optimization, not needed to prove the pipe).

import { build } from 'esbuild';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const r = (p) => resolve(root, p);

export const OUTFILE = r('example/android/app/src/main/assets/widget.bundle.js');
// The SAME bundle is shipped to iOS (the headless Hermes host evaluates the
// identical bytes on both platforms). Keep them in lockstep from one build.
export const OUTFILE_IOS = r('example/ios/Resources/widget.bundle.js');

/** Shared esbuild options so the build and the headless test bundle identically.
 *  Pass `{ write:false }` to get the bundle in memory (the test does this). */
export function bundleOptions(overrides = {}) {
  return {
    absWorkingDir: root,
    entryPoints: [r('example/widget/index.tsx')],
    outfile: OUTFILE,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    // Hermes supports well beyond es2017, but down-leveling our own newer
    // syntax (optional chaining, etc.) costs nothing and removes surprises.
    target: ['es2017'],
    jsx: 'automatic',
    define: {
      'process.env.NODE_ENV': '"production"',
      __DEV__: 'false',
    },
    // Resolve the published package name to the local renderer source, the way
    // a real consumer's import would resolve to the installed package.
    alias: {
      '@appsent-co/react-native-widget': r('src/index.ts'),
      '@appsent-co/react-native-widget/headless': r('src/headless.ts'),
    },
    // Shims for bare `global` / `process` that bundled CJS deps read at eval
    // time. Hermes provides `globalThis`; the host installs console/timers.
    banner: {
      js: [
        'if (typeof globalThis.global === "undefined") { globalThis.global = globalThis; }',
        'if (typeof globalThis.process === "undefined") { globalThis.process = { env: {} }; }',
      ].join('\n'),
    },
    minify: false,
    sourcemap: false,
    legalComments: 'none',
    logLevel: 'silent',
    ...overrides,
  };
}

/**
 * Hermes-compat post-process for esbuild's CJS-interop helper.
 *
 * esbuild re-exports CommonJS named bindings (React, react/jsx-runtime, ...)
 * via `__copyProps`, which does:
 *   for (let key of __getOwnPropNames(from))
 *     __defProp(to, key, { get: () => from[key], ... });
 * This relies on each for-of `let` iteration getting a *fresh* binding so the
 * lazy getter closure captures its own `key`. Hermes 0.14 does NOT honor that
 * for captured closures — every getter ends up reading the LAST `key`, so e.g.
 * `import_react.createElement` returns React's last export (`version` ->
 * "19.1.0") instead of the function.
 *
 * Rewrite the loop to `.forEach((key) => ...)`, where `key` is a function
 * parameter and therefore genuinely fresh per call — correct on Hermes and
 * Node alike. Guarded: throws if esbuild's helper shape changes, so this never
 * silently no-ops.
 */
export function patchHermesInterop(code) {
  const re =
    /for \(let key of __getOwnPropNames\(from\)\)\s*if \(!__hasOwnProp\.call\(to, key\) && key !== except\)\s*__defProp\(to, key, \{ get: \(\) => from\[key\], enumerable: !\(desc = __getOwnPropDesc\(from, key\)\) \|\| desc\.enumerable \}\);/g;
  const matches = code.match(re);
  if (!matches || matches.length === 0) {
    throw new Error(
      'patchHermesInterop: esbuild __copyProps loop not found — the helper ' +
        'shape changed. Re-derive the Hermes for-of/let workaround.'
    );
  }
  return code.replace(
    re,
    '__getOwnPropNames(from).forEach((key) => { ' +
      'if (!__hasOwnProp.call(to, key) && key !== except) ' +
      '__defProp(to, key, { get: () => from[key], enumerable: ' +
      '!(desc = __getOwnPropDesc(from, key)) || desc.enumerable }); });'
  );
}

async function main() {
  const result = await build(bundleOptions({ write: false, logLevel: 'info' }));
  const patched = patchHermesInterop(result.outputFiles[0].text);
  for (const out of [OUTFILE, OUTFILE_IOS]) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, patched);
    const kb = (statSync(out).size / 1024).toFixed(1);
    // eslint-disable-next-line no-console
    console.log(`✅ widget bundle -> ${out} (${kb} KB)`);
  }
}

// Run only when invoked directly (`node scripts/build-widget-bundle.mjs`), not
// when imported by the test.
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
