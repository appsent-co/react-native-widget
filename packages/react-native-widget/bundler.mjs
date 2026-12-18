// The widget bundler — esbuild config that turns a widget entry (the `.`/
// `./headless` authoring API + the author's components) into the single lean,
// React-Native-free IIFE the headless Hermes widget host evaluates. This ships
// IN THE PACKAGE so a consumer's Metro integration (`./metro` → withWidget) and
// one-shot embed build use the SAME bundler the framework was built/tested with —
// not a copy in their repo.
//
// Why esbuild and not Metro: the renderer has no react-native dependency, so a
// plain IIFE of `react` + `react-reconciler` + the renderer is far leaner and has
// no Metro/RN-runtime surface. Output is JS source — Hermes evaluates source
// directly, keeping the hermesc bytecode-version match off the critical path
// (bytecode is an opt-in precompile; see compileWidgetHbc).
//
// Everything here is pure/parameterized: callers pass `{ entry, projectRoot }`.
// The monorepo's own build script (scripts/build-widget-bundle.mjs) wraps this
// with its example.old defaults + CLI; the test suite drives these exports.

import { context } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';

// This file lives at the package root; resolve the bare package name to the
// compiled `dist/` entry when present (what published npm consumers ship),
// falling back to `src/` when running directly against unbuilt workspace source.
const here = dirname(fileURLToPath(import.meta.url));
const pkgEntry = (name) => {
  const distFile = resolve(here, 'dist', `${name}.js`);
  return existsSync(distFile) ? distFile : resolve(here, 'src', `${name}.ts`);
};

// Compilation-island guard for the './app' exclusion.
// A widget author could import the './app' push API into a component, which would
// drag the app-only `ReactWidgetCenter` TurboModule client (+ react-native refs
// that don't exist in the ~30MB iOS extension) into the widget bundle. The plugin
// marks those specifiers external during onResolve so they can never be inlined,
// even if a component imports them. The matching lint greps the built bytes
// (test/bundle-island.test.mjs). This is an `onResolve` plugin, not the plain
// `external` option, because `bundleOptions()` aliases the bare package name to a
// source file and esbuild applies that alias to the `/app` subpath before
// honoring a string `external` — the callback runs first and wins.

/** esbuild plugin: mark the APP-island specifiers external before alias/resolve
 *  can pull them in. Matches the published subpath AND the source files (so it
 *  works whether the package is the workspace src or an installed copy). */
export function islandGuardPlugin() {
  return {
    name: 'rnw-island-guard',
    setup(buildApi) {
      const filter =
        /(^@appsent-co\/react-native-widget\/app$)|(\/react-native-widget\/(src|dist)\/(app|widgetCenter|NativeReactWidgetCenter|hotReload)(\.[cm]?[jt]s)?$)/;
      buildApi.onResolve({ filter }, (args) => ({ path: args.path, external: true }));
    },
  };
}

/**
 * Shared esbuild options for the widget bundle. `entry` (the widget entry, e.g.
 * `widget/index.tsx`) is required; `projectRoot` sets esbuild's working dir (and
 * defaults to `process.cwd()`). All other esbuild fields can be overridden.
 */
export function bundleOptions(opts = {}) {
  const { entry, projectRoot, ...overrides } = opts;
  if (!entry) {
    throw new Error(
      'bundleOptions: `entry` is required (the widget bundle entry, e.g. widget/index.tsx)'
    );
  }
  const cwd = projectRoot ?? process.cwd();
  return {
    absWorkingDir: cwd,
    entryPoints: [entry],
    // Placeholder output path; in-memory builds (`write:false`, the watch + tests)
    // never write it, and file builds override `outfile`. esbuild just wants one.
    outfile: join(cwd, 'widget.bundle.js'),
    bundle: true,
    format: 'iife',
    platform: 'browser',
    // Hermes supports well beyond es2017, but down-leveling our own newer syntax
    // (optional chaining, etc.) costs nothing and removes surprises.
    target: ['es2017'],
    // Force-lower async/await so the bundle runs on OLDER Hermes too (the vendored
    // full iOS Hermes 0.12 can't compile async source). esbuild rewrites it to a
    // Promise-based helper — loaders keep writing async/await.
    supported: { 'async-await': false },
    jsx: 'automatic',
    define: {
      'process.env.NODE_ENV': '"production"',
      __DEV__: 'false',
    },
    // Resolve the published package name to this package's renderer, the way a
    // real consumer's import resolves to the installed package. Anchored to
    // this file's own `dist/` (or `src/` fallback), so it works in the workspace
    // AND when installed from npm.
    alias: {
      '@appsent-co/react-native-widget': pkgEntry('index'),
      '@appsent-co/react-native-widget/headless': pkgEntry('headless'),
    },
    // Shims for bare `global` / `process` that bundled CJS deps read at eval time.
    // Hermes provides `globalThis`; the host installs console/timers.
    banner: {
      js: [
        'if (typeof globalThis.global === "undefined") { globalThis.global = globalThis; }',
        'if (typeof globalThis.process === "undefined") { globalThis.process = { env: {} }; }',
      ].join('\n'),
    },
    minify: true,
    sourcemap: false,
    legalComments: 'none',
    logLevel: 'silent',
    // The app-island wrapper + codegen spec import 'react-native'; esbuild can't
    // parse RN's Flow-typed source, so mark it external. The real widget entry
    // never imports RN, so the bundle output is byte-identical; the island
    // negative-control inherits this, which keeps that control buildable.
    external: ['react-native'],
    ...overrides,
    // Island guard goes last so it is always present ahead of any caller plugins —
    // the './app' push API can never be inlined. The image-asset plugin sits
    // alongside it so EVERY build path turns `import x from './y.png'` into the
    // same `{uri,width,height,scale}` object, byte-for-byte.
    plugins: [islandGuardPlugin(), imageAssetPlugin(), ...(overrides.plugins ?? [])],
  };
}

/** The dev variant of `bundleOptions`: same config (island guard, async-await
 *  lowering, alias, banners) but with DEV gates ON — `__DEV__ === true` and
 *  NODE_ENV=development — so widget code sees the same flags the host app does
 *  during development. Output is still source the full Hermes VM evaluates. */
export function devBundleOptions(opts = {}) {
  const base = bundleOptions(opts);
  return {
    ...base,
    minify: false,
    define: {
      ...base.define,
      'process.env.NODE_ENV': '"development"',
      __DEV__: 'true',
    },
  };
}

// ── Image asset import ─────────────────────────────────────────────────────
// "Standard JS image import": `import logo from './logo.png'` resolves to the
// LOCKED source object `{ uri, width, height, scale }` (see Image.tsx). We do
// this in esbuild (not Metro) so every consumer of bundleOptions() shares one
// identical implementation. Everything here is deterministic — no Date/random —
// so the same asset always yields byte-identical output.

/** MIME type for a supported image extension. */
const IMAGE_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

/**
 * Parse an image's INTRINSIC pixel dimensions straight from its header bytes.
 * Deterministic and dependency-free; throws (naming the file) on anything it
 * cannot decode so an unsupported/corrupt asset fails the build loudly rather
 * than shipping wrong dimensions.
 *
 *   - PNG:  the IHDR chunk — bytes 16..20 = width (BE u32), 20..24 = height.
 *   - GIF:  the logical screen descriptor — bytes 6..8 = width (LE u16),
 *           8..10 = height (LE u16).
 *   - JPEG: scan `0xFF` markers for a Start-Of-Frame (SOF0..SOF15 = 0xC0..0xCF,
 *           excluding the non-SOF 0xC4/0xC8/0xCC); the segment is
 *           [len:2][precision:1][height:2][width:2].
 *   - WEBP: RIFF container — read the VP8 / VP8L / VP8X chunk that follows the
 *           "WEBP" tag (best-effort for the three common encodings).
 */
export function imageDimensions(bytes, path) {
  const fail = (why) =>
    new Error(`imageAssetPlugin: cannot read image dimensions of ${path}: ${why}`);

  // PNG — signature 0x89 'P' 'N' 'G' then IHDR with width/height as BE u32.
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }

  // GIF — 'GIF8' then the logical screen descriptor (width/height as LE u16).
  if (
    bytes.length >= 10 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
  }

  // JPEG — starts with SOI (0xFFD8). Walk marker segments to the first SOF.
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = bytes[offset + 1];
      if (marker === 0xff) {
        offset += 1;
        continue;
      }
      // Standalone markers (no length payload): RSTn (0xD0-0xD7), SOI, EOI, TEM.
      if ((marker >= 0xd0 && marker <= 0xd9) || marker === 0x01 || marker === 0x00) {
        offset += 2;
        continue;
      }
      const segLen = bytes.readUInt16BE(offset + 2);
      const isSOF =
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc;
      if (isSOF) {
        const height = bytes.readUInt16BE(offset + 5);
        const width = bytes.readUInt16BE(offset + 7);
        return { width, height };
      }
      offset += 2 + segLen;
    }
    throw fail('no SOF marker found in JPEG stream');
  }

  // WEBP — 'RIFF' .... 'WEBP' then a VP8 / VP8L / VP8X chunk.
  if (
    bytes.length >= 30 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const fourcc = bytes.toString('ascii', 12, 16);
    if (fourcc === 'VP8 ') {
      const width = bytes.readUInt16LE(26) & 0x3fff;
      const height = bytes.readUInt16LE(28) & 0x3fff;
      return { width, height };
    }
    if (fourcc === 'VP8L') {
      const b = bytes;
      const width = 1 + (((b[22] & 0x3f) << 8) | b[21]);
      const height = 1 + (((b[24] & 0x0f) << 10) | (b[23] << 2) | ((b[22] & 0xc0) >> 6));
      return { width, height };
    }
    if (fourcc === 'VP8X') {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return { width, height };
    }
    throw fail(`unsupported WEBP chunk "${fourcc}"`);
  }

  throw fail('unrecognized image format (expected PNG/JPEG/GIF/WEBP header)');
}

/**
 * esbuild plugin turning a `.png/.jpg/.jpeg/.gif/.webp` import into the locked
 * source object. `onResolve` claims the path into a private namespace; `onLoad`
 * reads the bytes, parses intrinsic dimensions, derives `scale` from an
 * `@2x`/`@3x` filename suffix, base64-embeds the bytes as a `data:` URI, and
 * emits `export default {uri,width,height,scale}`.
 */
export function imageAssetPlugin() {
  return {
    name: 'rnw-image-asset',
    setup(buildApi) {
      const filter = /\.(png|jpe?g|gif|webp)$/i;
      buildApi.onResolve({ filter }, (args) => ({
        path: resolve(args.resolveDir, args.path),
        namespace: 'rnw-image',
      }));
      buildApi.onLoad({ filter: /.*/, namespace: 'rnw-image' }, (args) => {
        const file = args.path;
        const ext = file.slice(file.lastIndexOf('.')).toLowerCase();
        const mime = IMAGE_MIME[ext];
        if (!mime) {
          throw new Error(`imageAssetPlugin: unsupported image extension for ${file}`);
        }
        const bytes = readFileSync(file);
        const { width, height } = imageDimensions(bytes, file);
        const m = /@([0-9]+)x\.[a-z0-9]+$/i.exec(file);
        const scale = m ? Number(m[1]) : 1;
        const uri = 'data:' + mime + ';base64,' + bytes.toString('base64');
        const source = { uri, width, height, scale };
        return { contents: 'export default ' + JSON.stringify(source) + ';', loader: 'js' };
      });
    },
  };
}

/**
 * Start an esbuild watch on the widget `entry`. Each successful rebuild is patched
 * (the Hermes interop fix) and handed to `onRebuild({ version, code })` with a
 * monotonically increasing version. Returns `{ getLatest, getVersion, dispose }`.
 * Used by the Metro dev-server middleware (./metroDevServer.mjs) and the tests.
 */
export async function watchWidgetBundle({ entry, projectRoot, onRebuild } = {}) {
  let version = 0;
  let latest = null;
  const ctx = await context(
    devBundleOptions({
      entry,
      projectRoot,
      write: false,
      logLevel: 'silent',
      plugins: [
        {
          name: 'rnw-dev-capture',
          setup(buildApi) {
            buildApi.onEnd((result) => {
              if (result.errors && result.errors.length) {
                // eslint-disable-next-line no-console
                console.error(`✗ widget bundle build failed:\n${result.errors.map((e) => e.text).join('\n')}`);
                return;
              }
              const out = result.outputFiles && result.outputFiles[0];
              if (!out) return;
              try {
                latest = patchHermesInterop(out.text);
              } catch (err) {
                // eslint-disable-next-line no-console
                console.error(`✗ widget bundle post-process failed: ${err.message}`);
                return;
              }
              version += 1;
              onRebuild?.({ version, code: latest });
            });
          },
        },
      ],
    })
  );
  await ctx.watch();
  return {
    getLatest: () => latest,
    getVersion: () => version,
    dispose: () => ctx.dispose(),
  };
}

/**
 * Hermes-compat post-process for esbuild's CJS-interop helper.
 *
 * esbuild re-exports CommonJS named bindings (React, react/jsx-runtime, ...) via
 * `__copyProps`, which does `for (let key of __getOwnPropNames(from)) __defProp(...
 * get: () => from[key] ...)`. This relies on each for-of `let` getting a *fresh*
 * binding so the lazy getter captures its own `key`. Hermes 0.14 does NOT honor
 * that for captured closures — every getter reads the LAST `key`, so e.g.
 * `import_react.createElement` returns React's last export (`version`) instead of
 * the function. Rewrite the loop to `.forEach((key) => ...)`, where `key` is a
 * function parameter and genuinely fresh per call — correct on Hermes and Node.
 * Guarded: throws if esbuild's helper shape changes, so this never silently no-ops.
 */
const IDENT = '[A-Za-z_$][\\w$]*';

// Structural matcher for esbuild's `__copyProps` `for (let <key> of <getNames>(<from>))`
// loop across BOTH unminified (`minify: false`) and minified (`minify: true`)
// bundles, regardless of identifier mangling, whitespace, braced vs unbraced
// loop body, arrow / ES5 `function()` / ES6 method-shorthand getter syntax, or
// `if` vs `&&` statement minification.
function buildCopyPropsLoopRegex(braced) {
  const cond =
    `(?:` +
    `if\\s*\\(\\s*!(${IDENT})\\.call\\(\\s*(${IDENT})\\s*,\\s*\\1\\s*\\)\\s*&&\\s*\\1\\s*!==\\s*(${IDENT})\\s*\\)\\s*` +
    `|` +
    `!(${IDENT})\\.call\\(\\s*(${IDENT})\\s*,\\s*\\1\\s*\\)\\s*&&\\s*\\1\\s*!==\\s*(${IDENT})\\s*&&\\s*` +
    `|` +
    `if\\s*\\(\\s*\\1\\s*!==\\s*(${IDENT})\\s*&&\\s*!(${IDENT})\\.call\\(\\s*(${IDENT})\\s*,\\s*\\1\\s*\\)\\s*\\)\\s*` +
    `|` +
    `\\1\\s*!==\\s*(${IDENT})\\s*&&\\s*!(${IDENT})\\.call\\(\\s*(${IDENT})\\s*,\\s*\\1\\s*\\)\\s*&&\\s*` +
    `)`;
  const getter =
    `(?:` +
    `get\\s*:\\s*(?:\\(\\s*\\)\\s*=>\\s*\\3\\[\\1\\]|function\\s*\\(\\s*\\)\\s*\\{\\s*return\\s+\\3\\[\\1\\]\\s*;?\\s*\\})` +
    `|` +
    `get\\s*\\(\\s*\\)\\s*\\{\\s*return\\s+\\3\\[\\1\\]\\s*;?\\s*\\}` +
    `)`;
  const body =
    `${cond}` +
    `(${IDENT})\\(\\s*(?:\\5|\\8|\\12|\\15)\\s*,\\s*\\1\\s*,\\s*\\{\\s*` +
    `${getter}\\s*,\\s*` +
    `enumerable\\s*:\\s*!\\(\\s*(${IDENT})\\s*=\\s*(${IDENT})\\(\\s*\\3\\s*,\\s*\\1\\s*\\)\\s*\\)\\s*\\|\\|\\s*\\17\\.enumerable\\s*` +
    `\\}\\s*\\)`;
  return new RegExp(
    `for\\s*\\(\\s*let\\s+(${IDENT})\\s+of\\s+(${IDENT})\\(\\s*(${IDENT})\\s*\\)\\s*\\)\\s*` +
      (braced ? `\\{\\s*${body}\\s*;?\\s*\\}(;?)` : `${body}(;?)`),
    'g'
  );
}

const COPY_PROPS_LOOP_BRACED_RE = buildCopyPropsLoopRegex(true);
const COPY_PROPS_LOOP_UNBRACED_RE = buildCopyPropsLoopRegex(false);

const UNPATCHED_COPY_LOOP_RE =
  /for\s*\(\s*let\s+[A-Za-z_$][\w$]*\s+of\b[^)]+\)[\s\S]{0,200}(?:get\s*:\s*(?:\(\s*\)\s*=>|function\s*\(\s*\))|get\s*\(\s*\)\s*\{)/;

export function patchHermesInterop(code) {
  let replaced = 0;
  const replacer = (
    _full,
    key,
    getNames,
    from,
    hasOwn1,
    to1,
    except1,
    hasOwn2,
    to2,
    except2,
    except3,
    hasOwn3,
    to3,
    except4,
    hasOwn4,
    to4,
    defProp,
    desc,
    getDesc,
    semi
  ) => {
    replaced += 1;
    const hasOwn = hasOwn1 ?? hasOwn2 ?? hasOwn3 ?? hasOwn4;
    const to = to1 ?? to2 ?? to3 ?? to4;
    const except = except1 ?? except2 ?? except3 ?? except4;
    return (
      `${getNames}(${from}).forEach((${key})=>{` +
      `if(!${hasOwn}.call(${to},${key})&&${key}!==${except})` +
      `${defProp}(${to},${key},{get:()=>${from}[${key}],enumerable:!(${desc}=${getDesc}(${from},${key}))||${desc}.enumerable})` +
      `})${semi || ';'}`
    );
  };
  let out = code.replace(COPY_PROPS_LOOP_BRACED_RE, replacer);
  out = out.replace(COPY_PROPS_LOOP_UNBRACED_RE, replacer);

  if (UNPATCHED_COPY_LOOP_RE.test(out)) {
    throw new Error(
      'patchHermesInterop: unrecognized for-of/let getter copy loop remained after patching — ' +
        'esbuild helper shape changed. Re-derive the Hermes for-of/let workaround.'
    );
  }

  if (replaced === 0) {
    // Pure-ESM bundles (no CJS interop helpers) do not emit __copyProps.
    // Fail loudly only when CJS-interop primitives AND a `for (let ... of ...)`
    // loop are present so a future esbuild change never silently no-ops.
    const hasCjsHelpers =
      out.includes('Object.getOwnPropertyNames') &&
      out.includes('Object.defineProperty') &&
      out.includes('Object.getOwnPropertyDescriptor');
    if (hasCjsHelpers && /\bfor\s*\(\s*let\b/.test(out)) {
      throw new Error(
        'patchHermesInterop: esbuild __copyProps loop not found — the helper ' +
          'shape changed. Re-derive the Hermes for-of/let workaround.'
      );
    }
  }

  return out;
}

// ── Hermes bytecode precompile ─────────────────────────────────────────────
// Ship the EMBEDDED widget bundle as precompiled Hermes bytecode (.hbc) so the
// release runtime skips the source parse/compile step — a cold-start + memory win
// in the ~30MB iOS extension. Compile with the hermesc INSIDE the installed
// react-native, so the bytecode version matches the hermes-engine/hermes-android
// runtime (bytecode is version-locked; a mismatched compiler yields a bundle the
// VM rejects). The same compile backs the opt-in dev-bytecode hot-reload path.

/** Hermes bytecode file magic: `0xc61fbc03` (first 4 bytes of any .hbc). */
export const HBC_MAGIC = Uint8Array.of(0xc6, 0x1f, 0xbc, 0x03);

/** Resolve react-native's bundled, version-matched hermesc binary, or null when
 *  it cannot be found (then callers fall back to shipping .js source). Supports
 *  RN 0.81–0.88+ (`hermes-compiler` package) as well as legacy `sdks/hermesc`. */
export function resolveHermesc(projectRoot = process.cwd()) {
  const platformDir =
    process.platform === 'win32'
      ? 'win64-bin'
      : process.platform === 'darwin'
        ? 'osx-bin'
        : 'linux64-bin';
  const binName = process.platform === 'win32' ? 'hermesc.exe' : 'hermesc';
  const req = createRequire(import.meta.url);
  const searchPaths = [projectRoot, here];
  const candidates = [];

  try {
    const rnPkg = req.resolve('react-native/package.json', { paths: searchPaths });
    searchPaths.unshift(rnPkg);
    candidates.push(resolve(dirname(rnPkg), 'sdks', 'hermesc', platformDir, binName));
  } catch {
    // react-native may be hoisted or resolved from another workspace
  }

  try {
    const hcPkg = req.resolve('hermes-compiler/package.json', { paths: searchPaths });
    candidates.unshift(resolve(dirname(hcPkg), 'hermesc', platformDir, binName));
  } catch {
    // hermes-compiler not present
  }

  for (const bin of candidates) {
    if (existsSync(bin)) return bin;
  }
  return null;
}

/** Compile `jsPath` to Hermes bytecode at `hbcPath` with RN's bundled hermesc
 *  (optimized `-O`, warnings off `-w` — the bundle reads runtime-provided globals
 *  hermesc can't see). Throws if hermesc is unavailable or the compile fails, so a
 *  broken precompile never silently ships stale/absent bytecode. Returns `hbcPath`. */
export function compileWidgetHbc(jsPath, hbcPath, projectRoot = process.cwd()) {
  const hermesc = resolveHermesc(projectRoot);
  if (!hermesc) {
    throw new Error(
      'compileWidgetHbc: hermesc not found. It ships inside react-native ' +
        '(hermes-compiler); ensure react-native is installed.'
    );
  }
  mkdirSync(dirname(hbcPath), { recursive: true });
  execFileSync(hermesc, ['-emit-binary', '-O', '-w', '-out', hbcPath, jsPath], {
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  return hbcPath;
}

/** Compile a JS bundle SOURCE STRING to Hermes bytecode and return the `.hbc`
 *  bytes as a Buffer. Used by the Metro dev-server middleware to serve fresh
 *  bytecode on demand (the opt-in dev-bytecode path for measuring the widget
 *  host's real memory — bytecode skips the source parse/compile that inflates the
 *  heap). Compiles via RN's version-matched hermesc so the bytecode matches the
 *  full DEBUG Hermes VM. Synchronous — fine for the human-paced dev edit loop. */
export function compileWidgetHbcFromSource(code, projectRoot = process.cwd()) {
  const dir = mkdtempSync(join(tmpdir(), 'rnw-hbc-'));
  try {
    const jsPath = join(dir, 'widget.bundle.js');
    const hbcPath = join(dir, 'widget.hbc');
    writeFileSync(jsPath, code);
    compileWidgetHbc(jsPath, hbcPath, projectRoot);
    return readFileSync(hbcPath);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
