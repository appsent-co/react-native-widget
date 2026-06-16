// Pure, dependency-free helpers behind the DEV hot-reload installer. There are
// NO `react-native` / TurboModule imports here on purpose: this module is
// unit-testable under plain Node (test/hot-reload.test.mts) and safe to evaluate
// anywhere. The React Native wiring (fetch, the widgetCenter client, dev-server
// URL resolution) lives in ./hotReload, which composes these.

/** The subset of the global object the Metro Fast Refresh runtime augments with
 *  `__accept` — called once per applied HMR patch in the host app's JS runtime. */
export interface AcceptGlobal {
  __accept?: (...args: unknown[]) => unknown;
}

/**
 * Hook Metro's `global.__accept` so `onPatch` runs on every applied Fast Refresh
 * patch, then chains the previous handler so the host app's own Fast Refresh
 * keeps working. This is the trigger Voltra's enableWidgetHotReload uses.
 *
 * NOTE: in this framework the widget bundle is built SEPARATELY from Metro, so
 * `__accept` only fires for HOST-APP code edits — not for widget .tsx edits.
 * ./hotReload therefore pairs this with a dev-server version poll. `onPatch`
 * exceptions are swallowed so a reload error can never break the app's HMR.
 *
 * Returns a `dispose()` that restores the prior `__accept`.
 */
export function installAcceptHook(g: AcceptGlobal, onPatch: () => void): () => void {
  const prev = g.__accept;
  g.__accept = (...args: unknown[]): unknown => {
    try {
      onPatch();
    } catch {
      // Never let a hot-reload failure break the host app's Fast Refresh.
    }
    return typeof prev === 'function' ? prev(...args) : undefined;
  };
  return () => {
    g.__accept = prev;
  };
}

/** Injectable timer surface so the poller is testable without real timers. */
export interface PollerTimers {
  setInterval: (cb: () => void, ms: number) => unknown;
  clearInterval: (handle: unknown) => void;
}

const realTimers: PollerTimers = {
  setInterval: (cb, ms) => setInterval(cb, ms),
  clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
};

/**
 * Poll a monotonically-increasing version (the dev server's `/version`) and fire
 * `onChange` whenever it differs from the last seen value. The first successful
 * read only establishes the baseline (no reload on connect); a value that
 * differs afterward — including a lower one after a dev-server restart — fires.
 * Overlapping ticks are coalesced, and read errors (server not up yet) are
 * ignored so polling survives a server that comes and goes.
 *
 * Returns a `dispose()` that clears the interval.
 */
export function createVersionPoller(opts: {
  getVersion: () => Promise<number | null> | number | null;
  onChange: (version: number) => void;
  intervalMs?: number;
  timers?: PollerTimers;
}): () => void {
  const { getVersion, onChange, intervalMs = 1000 } = opts;
  const timers = opts.timers ?? realTimers;
  let last: number | null = null;
  let inFlight = false;

  const tick = async (): Promise<void> => {
    if (inFlight) return;
    inFlight = true;
    try {
      const v = await getVersion();
      if (typeof v === 'number') {
        if (last !== null && v !== last) onChange(v);
        last = v;
      }
    } catch {
      // Dev server not reachable yet / transient — keep polling.
    } finally {
      inFlight = false;
    }
  };

  const handle = timers.setInterval(tick, intervalMs);
  return () => timers.clearInterval(handle);
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * Standard base64-encode a byte array. Dependency-free (no `btoa`/`Buffer`, which
 * aren't guaranteed on Hermes) and pure, so it's unit-testable under plain Node.
 *
 * The dev-bytecode hot-reload path fetches the widget bundle as Hermes BYTECODE
 * (binary) and must hand it to the native staging module, but the RN bridge can't
 * carry raw binary — so `hotReload` encodes the bytes with this and the native
 * side decodes them back to raw bytes before writing the staged file.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < len ? bytes[i + 1] : 0;
    const b2 = i + 2 < len ? bytes[i + 2] : 0;
    out += BASE64_ALPHABET[b0 >> 2];
    out += BASE64_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)];
    out += i + 1 < len ? BASE64_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)] : '=';
    out += i + 2 < len ? BASE64_ALPHABET[b2 & 0x3f] : '=';
  }
  return out;
}
