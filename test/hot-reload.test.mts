// Hot-reload tests. Run via tsx (it imports the .ts core directly):
//   tsx test/hot-reload.test.mts   (chained from `pnpm test`)
//
// Covers the parts of widget hot reload that run OUTSIDE a device:
//   (1) the Metro dev-server middleware (createWidgetDevMiddleware): mounted on a
//       throwaway http server it serves the freshest bundle on /__rnw/bundle.js,
//       rebuilds on a source edit + bumps /__rnw/version, serves Hermes bytecode
//       on /__rnw/bundle.hbc, and falls through to `next()` for foreign paths.
//   (2) the pure, RN-free helpers (hotReloadCore): the Metro `__accept` hook
//       chaining, the version poller's change detection, and the base64 encoder
//       the bytecode path uses to ship bytes over the RN bridge.
// The on-device fetch→stage→reload wiring (hotReload.ts) imports react-native
// and is exercised by the native review/manual run, not here.

import {createServer} from 'node:http';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import type {AddressInfo} from 'node:net';
import {fileURLToPath} from 'node:url';
import {dirname, join, resolve} from 'node:path';

import {bundleOptions, devBundleOptions, HBC_MAGIC, resolveHermesc} from '../scripts/build-widget-bundle.mjs';
import {createWidgetDevMiddleware} from '../packages/react-native-widget/metroDevServer.mjs';
import {
  bytesToBase64,
  createVersionPoller,
  installAcceptHook,
  type AcceptGlobal,
  type PollerTimers,
} from '../packages/react-native-widget/src/hotReloadCore.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
function check(label: string, ok: boolean, detail = ''): void {
  if (ok) {
    console.log(`PASS  ${label}`);
  } else {
    failures++;
    console.log(`FAIL  ${label}${detail ? `  (${detail})` : ''}`);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 15000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return true;
    await sleep(100);
  }
  return false;
}

// ── (0) devBundleOptions flips the DEV gates ───────────────────────────────
// The hot-reload bundle must be the DEV variant (so widget code sees the same
// __DEV__/NODE_ENV the host app does); the production build must stay gated off.
{
  const dev = devBundleOptions();
  const prod = bundleOptions();
  check('devBundleOptions sets __DEV__ = true', dev.define.__DEV__ === 'true', String(dev.define.__DEV__));
  check(
    'devBundleOptions sets NODE_ENV = development',
    dev.define['process.env.NODE_ENV'] === '"development"',
    String(dev.define['process.env.NODE_ENV'])
  );
  check('production bundleOptions keeps __DEV__ = false', prod.define.__DEV__ === 'false', String(prod.define.__DEV__));
}

const entrySource = (marker: string) =>
  "import {registerWidget} from '@appsent-co/react-native-widget/headless';\n" +
  "import {View, Text} from '@appsent-co/react-native-widget';\n" +
  `function W() { return <View><Text>${marker}</Text></View>; }\n` +
  'registerWidget(W);\n';

// ── (1) Metro dev middleware: watch + rebuild + serve ──────────────────────
// The temp entry lives UNDER the repo so its bare `react` / `react-reconciler`
// imports resolve through the root node_modules (same as the island control).
{
  const tmpDir = mkdtempSync(join(root, 'test', 'tmp-hotreload-'));
  const entry = join(tmpDir, 'entry.tsx');
  writeFileSync(entry, entrySource('HOTRELOAD_MARKER_AAA'));

  let handle: Awaited<ReturnType<typeof createWidgetDevMiddleware>> | null = null;
  let server: ReturnType<typeof createServer> | null = null;
  try {
    handle = await createWidgetDevMiddleware({entry});
    const mw = handle;
    // Mount the middleware on a throwaway server. A foreign path falls through to
    // this 418 sentinel — the same `next()` that hands the request back to Metro.
    server = createServer((req, res) => {
      mw.middleware(req, res, () => {
        res.writeHead(418, {'content-type': 'text/plain'});
        res.end('fell-through');
      });
    });
    const srv = server;
    const base = await new Promise<string>((done) => {
      srv.listen(0, () => done(`http://localhost:${(srv.address() as AddressInfo).port}`));
    });

    const built = await waitFor(async () => {
      const r = await fetch(`${base}/__rnw/version`);
      const {version} = (await r.json()) as {version: number};
      return version >= 1;
    });
    check('dev middleware completes an initial build', built);

    const firstVersion = await fetch(`${base}/__rnw/version`)
      .then((r) => r.json())
      .then((b) => (b as {version: number}).version);

    const bundleA = await fetch(`${base}/__rnw/bundle.js`).then((r) => r.text());
    check('served bundle contains the original marker', bundleA.includes('HOTRELOAD_MARKER_AAA'));

    // Edit the source -> esbuild watch should rebuild and bump the version.
    writeFileSync(entry, entrySource('HOTRELOAD_MARKER_BBB'));
    const rebuilt = await waitFor(async () => {
      const r = await fetch(`${base}/__rnw/version`);
      const {version} = (await r.json()) as {version: number};
      return version > firstVersion;
    });
    check('editing a widget source triggers a rebuild (version bumps)', rebuilt);

    const bundleB = await fetch(`${base}/__rnw/bundle.js`).then((r) => r.text());
    check('served bundle reflects the edit (new marker)', bundleB.includes('HOTRELOAD_MARKER_BBB'));
    check('served bundle drops the old marker after edit', !bundleB.includes('HOTRELOAD_MARKER_AAA'));

    // The opt-in dev-bytecode endpoint: compiled with RN's version-matched
    // hermesc, so the served bytes carry the Hermes bytecode magic header.
    if (resolveHermesc() != null) {
      const hbcRes = await fetch(`${base}/__rnw/bundle.hbc`);
      check('bytecode endpoint responds 200', hbcRes.status === 200);
      const hbc = new Uint8Array(await hbcRes.arrayBuffer());
      const magicOk =
        hbc.length >= 4 &&
        hbc[0] === HBC_MAGIC[0] &&
        hbc[1] === HBC_MAGIC[1] &&
        hbc[2] === HBC_MAGIC[2] &&
        hbc[3] === HBC_MAGIC[3];
      check(
        'bytecode endpoint serves a real .hbc (Hermes magic header)',
        magicOk,
        magicOk ? '' : `first bytes: ${[...hbc.subarray(0, 4)].map((b) => b.toString(16)).join(' ')}`
      );
    } else {
      check('bytecode endpoint skipped (hermesc unavailable)', true);
    }

    const foreign = await fetch(`${base}/index.bundle?platform=ios`);
    check('foreign paths fall through to next() (handed to Metro)', foreign.status === 418);
  } catch (err) {
    check('dev middleware test ran without throwing', false, String(err));
  } finally {
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    if (handle) await handle.dispose();
    rmSync(tmpDir, {recursive: true, force: true});
  }
}

// ── (2a) installAcceptHook ─────────────────────────────────────────────────
{
  const order: string[] = [];
  const g: AcceptGlobal = {};
  g.__accept = (...args: unknown[]) => {
    order.push(`old:${String(args[0])}`);
    return 'OLD_RESULT';
  };
  const original = g.__accept;
  const dispose = installAcceptHook(g, () => order.push('patch'));

  const ret = g.__accept!('p1');
  check('accept hook runs onPatch BEFORE chaining the previous handler', order.join(',') === 'patch,old:p1', order.join(','));
  check('accept hook returns the previous handler result', ret === 'OLD_RESULT');

  dispose();
  check('accept hook dispose restores the original handler', g.__accept === original);

  // A thrown onPatch must not break the host app's Fast Refresh.
  const g2: AcceptGlobal = {__accept: () => 'STILL_HMR'};
  installAcceptHook(g2, () => {
    throw new Error('boom');
  });
  let threw = false;
  let result: unknown;
  try {
    result = g2.__accept!();
  } catch {
    threw = true;
  }
  check('a throwing onPatch never breaks __accept', !threw && result === 'STILL_HMR');

  // No previous handler: install + invoke must be safe and return undefined.
  const g3: AcceptGlobal = {};
  installAcceptHook(g3, () => order.push('patch3'));
  check('accept hook works with no previous handler', g3.__accept!() === undefined && order.includes('patch3'));
}

// ── (2b) createVersionPoller ───────────────────────────────────────────────
{
  let tick: (() => Promise<void>) | null = null;
  let cleared = false;
  const timers: PollerTimers = {
    setInterval: (cb) => {
      tick = cb as () => Promise<void>;
      return 1;
    },
    clearInterval: () => {
      cleared = true;
    },
  };

  let version = 5;
  const changes: number[] = [];
  const dispose = createVersionPoller({
    getVersion: () => version,
    onChange: (v) => changes.push(v),
    timers,
  });

  await tick!(); // first read establishes the baseline — no change fired
  check('poller does not fire on the first (baseline) read', changes.length === 0, changes.join(','));

  version = 6;
  await tick!();
  check('poller fires when the version increases', changes.join(',') === '6', changes.join(','));

  version = 6;
  await tick!();
  check('poller does not re-fire on an unchanged version', changes.join(',') === '6', changes.join(','));

  version = 1; // dev-server restart resets version lower — still a change
  await tick!();
  check('poller fires on a version change after a restart (lower value)', changes.join(',') === '6,1', changes.join(','));

  dispose();
  check('poller dispose clears the interval', cleared);
}

// ── (2c) bytesToBase64 ─────────────────────────────────────────────────────
// The dev-bytecode path ships Hermes bytecode over the RN bridge as base64; this
// pure encoder must match Node's Buffer base64 byte-for-byte (incl. padding) so
// the native side decodes the exact bytecode bytes.
{
  const cases: number[][] = [
    [],
    [0x00],
    [0xff],
    [0x00, 0x01],
    [0x4d, 0x61, 0x6e], // "Man" — the canonical no-padding triple
    [0x4d, 0x61], // "Ma"  — one '=' pad
    [0x4d], // "M"   — two '=' pad
    [0xc6, 0x1f, 0xbc, 0x03], // the Hermes bytecode magic bytes
    [0xfb, 0xef, 0xbe, 0x00, 0x10, 0x83, 0xff, 0x7f],
  ];
  let allOk = true;
  for (const c of cases) {
    const bytes = Uint8Array.from(c);
    const got = bytesToBase64(bytes);
    const expected = Buffer.from(bytes).toString('base64');
    if (got !== expected) {
      allOk = false;
      check(`bytesToBase64 matches Buffer for [${c.join(',')}]`, false, `got ${got} want ${expected}`);
    }
  }
  check('bytesToBase64 matches Node Buffer base64 across cases', allOk);
}

if (failures > 0) {
  console.error(`\nhot-reload: ${failures} check(s) FAILED`);
  process.exit(1);
} else {
  console.log('\nhot-reload OK ✅');
  process.exit(0);
}
