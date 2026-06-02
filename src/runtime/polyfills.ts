// Globals the React scheduler + React's error path expect, which standard
// React Native installs from `InitializeCore.js`. The headless widget runtime
// doesn't run InitializeCore, so we install a *minimal* subset here.
//
// Deliberately lighter than react-native-watchos `src/polyfills.ts`: a widget
// renders **headlessly and one-shot** (no live runtime at display time), so
// there is no `fetch`/`XHR`/`self`/WebSocket bridge to set up. Data-fetching
// widgets will reintroduce `fetch` later; for now the render is synchronous.
//
// Loaded as a side-effect import from `headless.ts`, before React initializes.

// Rich `console` shim — overrides the host's one-arg bootstrap with multi-arg
// formatting. Imported first so the rest of the bundle gets full behavior.
import './setupConsole';

interface HermesInternalShape {
  enablePromiseRejectionTracker?: (opts: {
    allRejections: boolean;
    onUnhandled?: (id: number, error: unknown) => void;
    onHandled?: (id: number) => void;
  }) => void;
}

interface ErrorUtilsShape {
  setGlobalHandler: (fn: (error: unknown, isFatal: boolean) => void) => void;
  getGlobalHandler: () => (error: unknown, isFatal: boolean) => void;
  reportError: (error: unknown) => void;
  reportFatalError: (error: unknown) => void;
}

const g = globalThis as unknown as {
  setImmediate?: unknown;
  clearImmediate?: unknown;
  queueMicrotask?: (cb: () => void) => void;
  setTimeout?: (cb: (...args: unknown[]) => void, ms: number) => number;
  reportError?: (error: unknown) => void;
  console?: { error: (...args: unknown[]) => void };
  HermesInternal?: HermesInternalShape;
  ErrorUtils?: ErrorUtilsShape;
};

// Schedule a continuation as soon as possible. Hermes (withMicrotaskQueue)
// provides `queueMicrotask`; fall back to `setTimeout(fn, 0)`. Without one of
// these, React work would be silently dropped — fail loudly instead.
function scheduleSoon(fn: () => void): void {
  if (typeof g.queueMicrotask === 'function') {
    g.queueMicrotask(fn);
  } else if (typeof g.setTimeout === 'function') {
    g.setTimeout(fn, 0);
  } else {
    throw new Error(
      'No microtask scheduling primitive (queueMicrotask / setTimeout) — the ' +
        'native widget host bootstrap must install at least one.'
    );
  }
}

// `setImmediate` — RN's scheduling primitive. The reconciler's sync path
// doesn't need it, but bundled RN-flavored code sometimes does; cheap insurance.
if (typeof g.setImmediate !== 'function') {
  let nextId = 1;
  const cleared = new Set<number>();
  g.setImmediate = function setImmediate(
    callback: (...args: unknown[]) => void,
    ...args: unknown[]
  ): number {
    if (typeof callback !== 'function') {
      throw new TypeError('setImmediate requires a function');
    }
    const id = nextId++;
    scheduleSoon(() => {
      if (cleared.delete(id)) return;
      callback(...args);
    });
    return id;
  };
  g.clearImmediate = function clearImmediate(id: number): void {
    cleared.add(id);
  };
}

// --- Uncaught error reporting ------------------------------------------------
// Route every uncaught error to `console.error`, which the host forwards via
// `__RNW_log`. Otherwise an error thrown off the sync render path (e.g. inside
// a microtask) tears down the runtime at the native exception boundary with no
// usable message.

function formatError(error: unknown): { message: string; stack?: string } {
  if (error instanceof Error) {
    return { message: error.message || String(error), stack: error.stack };
  }
  if (typeof error === 'object' && error != null) {
    const e = error as { message?: unknown; stack?: unknown };
    return {
      message:
        typeof e.message === 'string' ? e.message : JSON.stringify(error),
      stack: typeof e.stack === 'string' ? e.stack : undefined,
    };
  }
  return { message: String(error) };
}

function logError(prefix: string, error: unknown): void {
  const { message, stack } = formatError(error);
  g.console?.error?.(`${prefix} ${message}${stack ? '\n' + stack : ''}`);
}

// `reportError` — Web platform standard React 19 calls when it can't propagate
// an error further. Hermes doesn't ship it, so polyfill.
if (typeof g.reportError !== 'function') {
  g.reportError = (error: unknown) => logError('[reportError]', error);
}

// `ErrorUtils` — RN's legacy global. Route its handler to `console.error` too.
if (g.ErrorUtils != null) {
  g.ErrorUtils.setGlobalHandler((error, isFatal) => {
    logError(isFatal ? '[ErrorUtils fatal]' : '[ErrorUtils]', error);
  });
} else {
  let handler: (error: unknown, isFatal: boolean) => void = (error, isFatal) => {
    logError(isFatal ? '[ErrorUtils fatal]' : '[ErrorUtils]', error);
  };
  g.ErrorUtils = {
    setGlobalHandler: (fn) => {
      handler = fn;
    },
    getGlobalHandler: () => handler,
    reportError: (error) => handler(error, false),
    reportFatalError: (error) => handler(error, true),
  };
}

// Hermes promise-rejection tracker — surfaces rejections with no `.catch()`.
g.HermesInternal?.enablePromiseRejectionTracker?.({
  allRejections: true,
  onUnhandled: (id, error) => {
    logError(`[UnhandledPromiseRejection #${id}]`, error);
  },
});

export {};
