// Verify the Metro middleware, polling, and bytecode staging with a mock native module.
import {build} from 'esbuild';
import {runInNewContext} from 'node:vm';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import type {AddressInfo} from 'node:net';
import {fileURLToPath} from 'node:url';
import {dirname, join, resolve} from 'node:path';

import {bundleOptions, devBundleOptions, HBC_MAGIC, resolveHermesc} from '../scripts/build-widget-bundle.mjs';
import {createWidgetDevMiddleware} from '../packages/react-native-widget/metroDevServer.mjs';
import {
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

// Expo loads the same Metro config for release exports and development.
{
  const {withWidget} = createRequire(import.meta.url)('../packages/react-native-widget/metro.js');
  const previous = process.env.NODE_ENV;
  const enhanceMiddleware = (middleware: unknown) => middleware;
  const config = {server: {enhanceMiddleware}};
  try {
    process.env.NODE_ENV = 'production';
    check('production leaves existing Metro middleware untouched',
      withWidget(config) === config && config.server.enhanceMiddleware === enhanceMiddleware);
    process.env.NODE_ENV = 'development';
    withWidget(config);
    check('development installs the widget middleware',
      config.server.enhanceMiddleware !== enhanceMiddleware);
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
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

  let version: number | null = null;
  const changes: number[] = [];
  const dispose = createVersionPoller({
    getVersion: () => version,
    onChange: async (v) => { changes.push(v); return true; },
    timers,
  });

  await tick!();
  check('poller waits for a successful read', changes.length === 0);
  version = 5;
  await tick!();
  check('poller syncs on connection', changes.join(',') === '5');

  version = 6;
  await tick!();
  check('poller fires when the version increases', changes.join(',') === '5,6', changes.join(','));

  version = 6;
  await tick!();
  check('poller does not re-fire on an unchanged version', changes.join(',') === '5,6', changes.join(','));

  version = 1; // dev-server restart resets version lower — still a change
  await tick!();
  check('poller fires on a version change after a restart (lower value)', changes.join(',') === '5,6,1', changes.join(','));

  dispose();
  check('poller dispose clears the interval', cleared);
}

// Exercise the app entry with RN stubs to verify the custom path and the
// actual payload handed to the native bridge, including Base64 padding.
{
  const result = await build({
    entryPoints: [resolve(root, 'packages/react-native-widget/src/hotReload.ts')],
    format: 'iife',
    globalName: 'hotReload',
    define: { __DEV__: 'true' },
    bundle: true,
    write: false,
    plugins: [{
      name: 'native-stubs',
      setup(api) {
        api.onResolve({filter: /^(react-native|\.\/widgetCenter)$/}, ({path}) => ({
          path, namespace: 'stubs',
        }));
        api.onLoad({filter: /.*/, namespace: 'stubs'}, ({path}) => ({
          contents: path === 'react-native'
            ? 'export const NativeModules = {}, Platform = { OS: "ios" }'
            : 'export const isWidgetCenterAvailable = () => true, reloadWidget = globalThis.reload, stageDevBundle = globalThis.stage, stageDevBundleBytecode = globalThis.stage',
        }));
      },
    }],
  });
  const bytes = Uint8Array.from({length: 16385}, (_, i) => i % 256);
  const urls: string[] = [];
  let staged: string | undefined;
  const reloads: (string | undefined)[] = [];
  let poll: () => Promise<void> = async () => {};
  const sandbox = {
    console,
    reload: () => { reloads.push(staged); },
    stage: (encoded: string) => { staged = encoded; },
    setInterval: (cb: typeof poll) => { poll = cb; return 1; },
    clearInterval: () => {},
    fetch: async (url: string) => {
      urls.push(url.split('?')[0]);
      return {ok: urls.length !== 2, json: async () => ({version: 5}),
        text: async () => 'current source', arrayBuffer: async () => bytes.buffer};
    },
  };
  runInNewContext(result.outputFiles[0].text, sandbox);
  const {enableWidgetHotReload} = (sandbox as typeof sandbox & {
    hotReload: typeof import('../packages/react-native-widget/src/hotReload.ts')
  }).hotReload;
  const dispose = enableWidgetHotReload({
    devServerUrl: 'http://localhost:8081/',
    basePath: '/workspace/widgets/',
    bytecode: true,
  });
  try {
    await poll();
    check('no reload while the first bundle is unavailable', reloads.length === 0);
    await poll();
    await poll();
    check('same version retries once and stages before reload',
      reloads.length === 1 && reloads[0] === Buffer.from(bytes).toString('base64'));
    check('client uses custom path for polling and bytecode',
      urls.join(',') === ['version', 'bundle.hbc', 'version', 'bundle.hbc', 'version'].map(
        name => 'http://localhost:8081/workspace/widgets/' + name
      ).join(','));
    check('native bridge receives exact Base64 payload', staged === Buffer.from(bytes).toString('base64'));
  } finally {
    dispose();
  }
  const stop = enableWidgetHotReload({devServerUrl: 'http://localhost:8081'});
  try {
    await poll();
    check('source stages and reloads on the first successful poll',
      reloads.length === 2 && reloads[1] === 'current source');
  } finally {
    stop();
  }
}

if (failures > 0) {
  console.error(`\nhot-reload: ${failures} check(s) FAILED`);
  process.exit(1);
} else {
  console.log('\nhot-reload OK ✅');
  process.exit(0);
}
