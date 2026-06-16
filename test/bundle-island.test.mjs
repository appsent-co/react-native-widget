// The app-only `ReactWidgetCenter` push API (`react-native-widget/src/
// widgetCenter.ts`, the `./app` entry) must never end up in the widget bundle. If
// a widget author imported `@appsent-co/react-native-widget/app` into a component
// it would drag the TurboModule client — and references to native modules that
// don't exist in the ~30MB iOS extension process — into `widget.bundle.js` /
// `widget.hbc`.
//
// The guard is the esbuild island plugin in build-widget-bundle.mjs
// (`islandGuardPlugin`), which marks the './app' subpath + the widgetCenter
// source external during onResolve so they can never be inlined. This test greps
// the built bundle bytes for the ReactWidgetCenter client's implementation
// symbols and fails (exit 1) if any leaked in.
//
// It also runs a negative control so the lint cannot pass merely because nothing
// imports the push API: it builds a tiny entry that does `import` './app', first
// without the guard (proving the symbols would inline and the grep would catch a
// real leak), then with the standard guarded config (proving the guard keeps
// them out). If the unguarded control did not leak, the lint would be vacuous, so
// that case also fails the test.
//
// Run: node test/bundle-island.test.mjs   (or: pnpm test:island)

import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { tmpdir } from 'node:os';

import {
  bundleOptions,
  patchHermesInterop,
  OUTFILE,
} from '../scripts/build-widget-bundle.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// The implementation symbols that exist only inside the ReactWidgetCenter client
// module. None of these can appear in the widget bundle unless './app' was
// inlined. We key on these (not on the bare `require("...widgetCenter")` path
// string an external stub would leave) so the lint flags a real inline, not a
// harmless external ref.
const ISLAND_SYMBOLS = [
  'ReactWidgetCenter',        // the TurboModule name + spec/wrapper identifiers
  'isWidgetCenterAvailable',  // app-island public fn, unique to the wrapper
  'enableWidgetHotReload',    // app-island DEV hot-reload installer (./hotReload)
  'TurboModuleRegistry',      // the react-native registry — must never be in the widget bundle
];

let failures = 0;
function check(label, ok, detail = '') {
  if (ok) {
    console.log(`PASS  ${label}`);
  } else {
    failures++;
    console.log(`FAIL  ${label}${detail ? `  (${detail})` : ''}`);
  }
}

/** Which island symbols appear in `code` (empty array == clean). */
function leakedSymbols(code) {
  return ISLAND_SYMBOLS.filter((s) => code.includes(s));
}

// The widget bundle the native host evaluates: build it fresh and grep it.
{
  const result = await build(bundleOptions({ write: false }));
  const code = patchHermesInterop(result.outputFiles[0].text);
  const leaks = leakedSymbols(code);
  check(
    'real widget bundle (example/widget/index.tsx) has NO ReactWidgetCenter symbols',
    leaks.length === 0,
    leaks.length ? `leaked: ${leaks.join(', ')}` : ''
  );

  // Also lint the on-disk committed bundle if a build:bundle has been run, so a
  // stale checked-in artifact can't silently carry a leak past CI.
  if (existsSync(OUTFILE)) {
    const onDisk = readFileSync(OUTFILE, 'utf8');
    const diskLeaks = leakedSymbols(onDisk);
    check(
      'committed widget.bundle.js on disk has NO ReactWidgetCenter symbols',
      diskLeaks.length === 0,
      diskLeaks.length ? `leaked: ${diskLeaks.join(', ')}` : ''
    );
  }
}

// Negative control — prove the lint is not vacuous. A tiny entry that imports
// './app':
//   (a) built without the island guard -> symbols must leak (the grep works);
//   (b) built with the standard guarded config -> symbols must be kept out.
// The entry lives under example/widget/ so the package-subpath import and the
// alias resolve exactly as a real widget component's would.
{
  const tmpDir = mkdtempSync(join(tmpdir(), 'rnw-island-'));
  const entry = join(tmpDir, 'leak-entry.tsx');
  writeFileSync(
    entry,
    "import { mergeWidgetState, setWidgetState } from '@appsent-co/react-native-widget/app';\n" +
      'export const leak = { mergeWidgetState, setWidgetState };\n'
  );

  // The base config also aliases the bare package name to a file; that breaks
  // resolution of the '/app' subpath on its own (esbuild treats it as a path
  // under that file). Add an explicit '/app' subpath alias so resolution
  // succeeds — then the only thing keeping ReactWidgetCenter out is the island guard.
  const appAlias = resolve(root, 'packages/react-native-widget/src/app.ts');
  const guarded = bundleOptions({
    write: false,
    entryPoints: [entry],
    format: 'esm',
    alias: {
      '@appsent-co/react-native-widget': resolve(root, 'packages/react-native-widget/src/index.ts'),
      '@appsent-co/react-native-widget/headless': resolve(
        root,
        'packages/react-native-widget/src/headless.ts'
      ),
      '@appsent-co/react-native-widget/app': appAlias,
    },
  });

  // (a) Unguarded: same options minus the island plugin -> ReactWidgetCenter inlines.
  const unguarded = { ...guarded, plugins: [] };
  const unguardedRes = await build(unguarded);
  const unguardedCode = unguardedRes.outputFiles[0].text;
  const unguardedLeaks = leakedSymbols(unguardedCode);
  check(
    'negative control: WITHOUT the guard, importing ./app DOES inline ReactWidgetCenter symbols (lint is meaningful)',
    unguardedLeaks.length > 0,
    unguardedLeaks.length
      ? `inlined: ${unguardedLeaks.join(', ')}`
      : 'NOTHING inlined — the grep would never catch a real leak; lint is vacuous'
  );

  // (b) Guarded: the standard config keeps the same import out.
  const guardedRes = await build(guarded);
  const guardedCode = guardedRes.outputFiles[0].text;
  const guardedLeaks = leakedSymbols(guardedCode);
  check(
    'negative control: WITH the guard, importing ./app keeps ReactWidgetCenter symbols OUT',
    guardedLeaks.length === 0,
    guardedLeaks.length ? `leaked despite guard: ${guardedLeaks.join(', ')}` : ''
  );

  rmSync(tmpDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(
    `\nbundle-island: ${failures} check(s) FAILED — the './app' push API ` +
      `leaked into the widget bundle (or the lint went vacuous). The widget ` +
      `bundle must never contain the ReactWidgetCenter client. Fix the import ` +
      `or the island guard in scripts/build-widget-bundle.mjs.`
  );
  process.exit(1);
} else {
  console.log('\nbundle-island OK ✅ — ./app stays out of the widget bundle.');
  process.exit(0);
}
