// One-line Metro integration for widget hot reload.
//
//   // metro.config.js
//   const { getDefaultConfig } = require('expo/metro-config');
//   const { withWidget } = require('@appsent-co/react-native-widget/metro');
//   module.exports = withWidget(getDefaultConfig(__dirname));
//
// That's it: `expo start` now also watches the widget entry, rebuilds it, and
// serves the freshest bundle (source, or Hermes bytecode on demand) on Metro's
// OWN port under `/__rnw/*`. The app-island `enableWidgetHotReload()` polls +
// fetches from there, stages the bundle, and re-renders the on-device widget. No
// second process, no second port. See ./metroDevServer.mjs + ./src/hotReload.ts.
//
// This file is CommonJS so a CJS metro.config.js can `require()` it; the dev
// server itself is ESM (esbuild), loaded lazily via dynamic import so this
// integration adds nothing to a release/CI build that never starts the server.

const path = require('path');
const { pathToFileURL } = require('url');

// Resolved lazily (ESM) the first time the dev server starts.
const DEV_SERVER_MODULE = pathToFileURL(path.join(__dirname, 'metroDevServer.mjs')).href;

/**
 * Wrap a Metro config so its dev server also serves the widget hot-reload
 * endpoints. Returns the same config (mutated), so it composes:
 *
 *   module.exports = withWidget(getDefaultConfig(__dirname), { entry: 'widget/index.tsx' });
 *
 * Options:
 *   - `entry`     widget bundle entry, relative to the project (default
 *                 `widget/index.tsx`).
 *   - `basePath`  URL namespace for the endpoints (default `/__rnw`).
 */
function withWidget(config, options = {}) {
  // Expo also initializes Metro middleware for release exports. A persistent
  // esbuild watcher can keep the native bundling process open after export.
  if (process.env.NODE_ENV === 'production') return config;

  const projectRoot = config.projectRoot || process.cwd();
  const entry = path.resolve(projectRoot, options.entry || 'widget/index.tsx');
  const { basePath } = options;

  config.server = config.server || {};
  const prevEnhance = config.server.enhanceMiddleware;

  config.server.enhanceMiddleware = (metroMiddleware, metroServer) => {
    // Honor any existing enhancer first, then wrap its result.
    const base = prevEnhance ? prevEnhance(metroMiddleware, metroServer) : metroMiddleware;

    // Start the widget dev server exactly once (enhanceMiddleware runs once per
    // server start). Requests before it resolves fall through to Metro.
    let widget = null;
    const ready = import(DEV_SERVER_MODULE)
      .then((mod) => mod.createWidgetDevMiddleware({ entry, projectRoot, basePath }))
      .then((handle) => {
        widget = handle;
      })
      .catch((err) => {
        // eslint-disable-next-line no-console
        console.error('[react-native-widget] failed to start the widget dev server:', err);
      });

    return (req, res, next) => {
      const toBase = () => base(req, res, next);
      if (widget) {
        widget.middleware(req, res, toBase);
        return;
      }
      ready.then(() => (widget ? widget.middleware(req, res, toBase) : toBase())).catch(toBase);
    };
  };

  return config;
}

module.exports = { withWidget };
