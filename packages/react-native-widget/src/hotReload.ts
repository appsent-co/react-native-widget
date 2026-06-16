// ╔══════════════════════════════════════════════════════════════════════════╗
// ║  APP ISLAND ONLY — DEV hot reload. Never imported by headless.ts / index.ts.║
// ║  Marked external by scripts/build-widget-bundle.mjs (ISLAND_EXTERNALS) so it ║
// ║  can never enter the ~30MB widget bundle.                                    ║
// ╚══════════════════════════════════════════════════════════════════════════╝
//
// Voltra-style widget hot reload, adapted to this framework's architecture.
//
// Voltra hooks Metro's `global.__accept` and calls reloadWidgets(); its widget
// Provider re-fetches the freshest bundle from Metro on each reload. Here the
// widget bundle is built SEPARATELY from Metro (a lean, RN-free esbuild IIFE —
// see scripts/build-widget-bundle.mjs), and the widget render path reads an
// embedded bundle, not a Metro URL. So a bare `reloadWidget()` would just
// re-render the STALE embedded bundle. Two changes bridge that gap:
//
//   1. A widget dev server, now mounted ON METRO's own dev server
//      (scripts/metroWidgetDevServer.mjs, wired from metro.config.js): one
//      `expo start` watches widget sources, rebuilds the bundle, and serves it at
//      `/__rnw/bundle.js` (+ `/__rnw/bundle.hbc`) with a `/__rnw/version` poll
//      target — on Metro's OWN port. There is no separate process or port.
//   2. On each trigger we fetch that fresh bundle (the host app has the network;
//      the extension must not), STAGE it into the widget's shared storage via
//      `stageDevBundle()` / `stageDevBundleBytecode()`, then `reloadWidget()`.
//      The native render path prefers the staged bundle in DEBUG builds only.
//
// Triggers: (A) Metro `__accept` — covers host-app edits, the literal Voltra
// hook; and (B) a poll of the dev server's /__rnw/version — covers widget .tsx
// edits, which never reach Metro. Both funnel to the same fetch→stage→reload
// routine.
//
// Entirely DEV-gated: a release build returns a no-op (and tree-shakes the body
// behind `if (!__DEV__)`), and the native staging read is DEBUG-only, so even a
// stray call cannot inject code into a production widget.

import {NativeModules, Platform} from 'react-native';
import {
  isWidgetCenterAvailable,
  reloadWidget,
  stageDevBundle,
  stageDevBundleBytecode,
} from './widgetCenter';
import {
  bytesToBase64,
  createVersionPoller,
  installAcceptHook,
  type AcceptGlobal,
} from './hotReloadCore';

/** Metro's default dev-server port — the widget dev endpoints are mounted on
 *  Metro itself now, so they share its origin (host + port). */
const DEFAULT_METRO_PORT = 8081;

/** URL namespace the widget dev endpoints live under on Metro's server. Keep in
 *  sync with RNW_DEV_BASE_PATH in scripts/metroWidgetDevServer.mjs. */
const DEV_BASE_PATH = '/__rnw';

export interface HotReloadOptions {
  /** Origin of the widget hot-reload dev server. Defaults to Metro's own origin
   *  (host + port from its scriptURL), since the widget endpoints are served by
   *  Metro — so it works on a simulator, an Android emulator, and a device alike.
   *  Override only if you serve the widget bundle from somewhere else. */
  devServerUrl?: string;
  /** Target a single widget kind; null/omitted reloads every widget. */
  widgetId?: string | null;
  /** Version-poll interval in ms (default 1000). Set to 0 to disable polling and
   *  rely solely on the Metro `__accept` hook. */
  pollMs?: number;
  /** Stage Hermes BYTECODE instead of JS source (default false). Opt in to
   *  measure the widget host's REAL memory footprint in dev — bytecode skips the
   *  source parse/compile transient that inflates the heap, matching the embedded
   *  release path. Costs ~100-300ms/edit (Metro compiles with RN's bundled,
   *  version-matched hermesc). Leave off for the fast JS edit loop. */
  bytecode?: boolean;
}

/** Reuse Metro's own scriptURL so the dev server resolves correctly everywhere:
 *  a simulator (localhost), an Android emulator (10.0.2.2), or a physical device
 *  (the dev machine's LAN IP) — all encoded there. Returns the full origin
 *  (`http://host:port`) because the widget endpoints live on Metro's server. */
function metroOrigin(): string {
  try {
    const sourceCode = NativeModules?.SourceCode as
      | {scriptURL?: string; getConstants?: () => {scriptURL?: string}}
      | undefined;
    const scriptURL = sourceCode?.scriptURL ?? sourceCode?.getConstants?.().scriptURL;
    const match = scriptURL?.match(/^(https?:\/\/[^/]+)/);
    if (match) return match[1];
  } catch {
    // Fall through to the platform default.
  }
  const host = Platform.OS === 'android' ? '10.0.2.2' : 'localhost';
  return `http://${host}:${DEFAULT_METRO_PORT}`;
}

function resolveDevServerUrl(explicit?: string): string {
  if (explicit) return explicit.replace(/\/+$/, '');
  return metroOrigin();
}

/** Fetch the freshest bundle (JS source, or bytecode when `bytecode` is set),
 *  stage it into the widget's shared storage, and ask the OS to re-render. A
 *  cache-buster defeats any intermediary caching. */
async function pullAndReload(
  devServerUrl: string,
  widgetId: string | null,
  bytecode: boolean,
): Promise<void> {
  try {
    const ts = Date.now();
    if (bytecode) {
      const res = await fetch(`${devServerUrl}${DEV_BASE_PATH}/bundle.hbc?ts=${ts}`);
      // A non-OK status is transient: the server replies 503 while its first
      // build is in flight (or 500 if hermesc is misconfigured). Skip quietly —
      // the next __accept/poll retries.
      if (!res.ok) return;
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length === 0) return;
      stageDevBundleBytecode(bytesToBase64(bytes), widgetId);
    } else {
      const res = await fetch(`${devServerUrl}${DEV_BASE_PATH}/bundle.js?ts=${ts}`);
      if (!res.ok) return;
      const js = await res.text();
      if (!js) return;
      stageDevBundle(js, widgetId);
    }
    reloadWidget(widgetId);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(`[react-native-widget] hot reload failed: ${String(err)}`);
  }
}

/**
 * Enable DEV widget hot reload. Call once at host-app startup:
 *
 *   import {enableWidgetHotReload} from '@appsent-co/react-native-widget/app';
 *   if (__DEV__) enableWidgetHotReload();
 *
 * The widget dev server runs as part of Metro now, so there is nothing extra to
 * start — just `expo start` (see example/metro.config.js). To measure the widget
 * host's real memory in dev, stage bytecode instead of source:
 *
 *   if (__DEV__) enableWidgetHotReload({bytecode: true});
 *
 * Returns a `dispose()` that removes the `__accept` hook and stops polling
 * (rarely needed). A no-op in release builds.
 */
export function enableWidgetHotReload(options: HotReloadOptions = {}): () => void {
  if (!__DEV__) {
    return () => {};
  }

  if (!isWidgetCenterAvailable()) {
    // eslint-disable-next-line no-console
    console.warn(
      '[react-native-widget] enableWidgetHotReload(): the ReactWidgetCenter ' +
        'native module is unavailable — hot reload is a no-op. Call this from ' +
        'the host RN app (not the widget extension) with the native module linked.'
    );
    return () => {};
  }

  const widgetId = options.widgetId ?? null;
  const devServerUrl = resolveDevServerUrl(options.devServerUrl);
  const pollMs = options.pollMs ?? 1000;
  const bytecode = options.bytecode ?? false;
  const reload = (): void => {
    void pullAndReload(devServerUrl, widgetId, bytecode);
  };

  // Trigger A (Voltra-style): a Metro Fast Refresh patch in host-app code.
  const disposeAccept = installAcceptHook(globalThis as unknown as AcceptGlobal, reload);

  // Trigger B: the widget dev server's own rebuilds — the case that matters for
  // widget .tsx edits, which never reach Metro's __accept.
  let disposePoller = (): void => {};
  if (pollMs > 0) {
    disposePoller = createVersionPoller({
      intervalMs: pollMs,
      onChange: reload,
      getVersion: async () => {
        const res = await fetch(`${devServerUrl}${DEV_BASE_PATH}/version?ts=${Date.now()}`);
        if (!res.ok) return null;
        const body = (await res.json()) as {version?: number};
        return typeof body.version === 'number' ? body.version : null;
      },
    });
  }

  // eslint-disable-next-line no-console
  console.log(
    `[react-native-widget] widget hot reload enabled (dev server ${devServerUrl}` +
      `${bytecode ? ', bytecode' : ''})`
  );

  return () => {
    disposeAccept();
    disposePoller();
  };
}
