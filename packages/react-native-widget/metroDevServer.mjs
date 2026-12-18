// Widget hot-reload dev server, mounted on METRO's own dev server.
//
// The widget bundle is built SEPARATELY from Metro (a lean, RN-free esbuild IIFE
// the headless Hermes host evaluates — see ./bundler.mjs), so editing a widget
// .tsx never enters Metro's graph and never triggers Fast Refresh. Rather than a
// SECOND watch+serve process on its own port, this folds the whole thing into
// Metro: `./metro.js` (`withWidget`) wires `createWidgetDevMiddleware` into
// `server.enhanceMiddleware`, so the esbuild watch starts inside Metro's process
// and the freshest bundle is served on Metro's OWN port. One `expo start`.
//
// Endpoints (under `basePath`, default `/__rnw`, namespaced so they can never
// collide with Metro's own `*.bundle` / `/assets` routes):
//   GET /__rnw/bundle.js   → freshest widget bundle SOURCE (no-store)
//   GET /__rnw/bundle.hbc  → freshest widget bundle as Hermes BYTECODE, compiled
//                            on demand with RN's version-matched hermesc (the
//                            opt-in dev-bytecode path — used to measure the
//                            widget host's real memory, since bytecode skips the
//                            source parse/compile that inflates the heap)
//   GET /__rnw/version     → { version } (cheap poll target for hotReload.ts)
//
// The app-island `enableWidgetHotReload()` polls /version, then fetches
// /bundle.js (or /bundle.hbc when `{ bytecode: true }`), stages it into the
// widget's shared storage, and asks the OS to re-render. See ./src/hotReload.ts.

import { watchWidgetBundle, compileWidgetHbcFromSource } from './bundler.mjs';

/** Default URL namespace for the widget dev endpoints. Distinct from any Metro
 *  route so the wrapping middleware can intercept it before Metro. */
export const RNW_DEV_BASE_PATH = '/__rnw';

/**
 * Build the widget hot-reload middleware backed by an esbuild watch on `entry`.
 *
 * Returns `{ middleware, dispose, getVersion, getLatest }`:
 *   - `middleware(req, res, next)` is a connect-style handler. It serves the
 *     `${basePath}/*` endpoints above and calls `next()` for everything else, so
 *     the caller can chain it ahead of Metro's own middleware.
 *   - `dispose()` tears down the esbuild watcher.
 *
 * `entry` is the widget bundle entry (e.g. `<project>/widget/index.tsx`);
 * `projectRoot` sets esbuild's working dir (the consumer's project).
 */
export async function createWidgetDevMiddleware({
  entry,
  projectRoot,
  basePath = RNW_DEV_BASE_PATH,
} = {}) {
  /** Memoized bytecode for the current `version` so repeated /bundle.hbc polls
   *  don't re-spawn hermesc (~150ms) for an unchanged bundle. */
  let hbcCache = { version: -1, buffer: null };

  const watcher = await watchWidgetBundle({
    entry,
    projectRoot,
    onRebuild: ({ version }) => {
      // eslint-disable-next-line no-console
      console.log(`🔁 widget bundle rebuilt (v${version})`);
    },
  });

  /** Compile (or return cached) Hermes bytecode for the freshest bundle. Returns
   *  null when no build has completed yet. Throws if hermesc fails. */
  function latestHbc() {
    const code = watcher.getLatest();
    if (code == null) return null;
    const version = watcher.getVersion();
    if (hbcCache.version === version && hbcCache.buffer) return hbcCache.buffer;
    const buffer = compileWidgetHbcFromSource(code, projectRoot);
    hbcCache = { version, buffer };
    return buffer;
  }

  function middleware(req, res, next) {
    const path = (req.url || '/').split('?')[0];

    if (path === `${basePath}/bundle.js`) {
      const code = watcher.getLatest();
      if (code == null) {
        res.writeHead(503, { 'content-type': 'application/javascript; charset=utf-8' });
        res.end('// widget bundle still building…\n');
        return;
      }
      res.writeHead(200, {
        'content-type': 'application/javascript; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(code);
      return;
    }

    if (path === `${basePath}/bundle.hbc`) {
      let buffer;
      try {
        buffer = latestHbc();
      } catch (err) {
        // hermesc missing or compile failed — surface it so the client logs and
        // the developer fixes their toolchain rather than silently shipping JS.
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
        res.end(`widget bytecode compile failed: ${String(err && err.message ? err.message : err)}`);
        return;
      }
      if (buffer == null) {
        res.writeHead(503, { 'content-type': 'text/plain' });
        res.end('widget bundle still building…');
        return;
      }
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'cache-control': 'no-store',
      });
      res.end(buffer);
      return;
    }

    if (path === `${basePath}/version`) {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ version: watcher.getVersion() }));
      return;
    }

    // Not ours — hand back to Metro.
    next();
  }

  // Stop the esbuild watcher. The middleware holds no other live state — it lives
  // for the Metro process and the OS reclaims it on exit; this is here so
  // callers/tests that create a middleware can tear the watcher back down.
  async function dispose() {
    await watcher.dispose();
  }

  return {
    middleware,
    dispose,
    getVersion: () => watcher.getVersion(),
    getLatest: () => watcher.getLatest(),
  };
}
