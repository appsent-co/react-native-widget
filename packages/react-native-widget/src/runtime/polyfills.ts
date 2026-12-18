// Headless Hermes skips React Native's InitializeCore. Install the console
// first so the scheduler, fetch and error handlers can report failures.
import './setupConsole';

import { installFetch } from './fetch';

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

// The console bridge handles stacks and circular references.
function logError(prefix: string, error: unknown): void {
  g.console?.error?.(prefix, error);
}

if (typeof g.reportError !== 'function') {
  g.reportError = (error: unknown) => logError('[reportError]', error);
}

function logReactNativeError(error: unknown, isFatal: boolean): void {
  logError(isFatal ? '[ErrorUtils fatal]' : '[ErrorUtils]', error);
}

if (g.ErrorUtils != null) {
  g.ErrorUtils.setGlobalHandler(logReactNativeError);
} else {
  let handler = logReactNativeError;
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

installFetch(globalThis as unknown as Parameters<typeof installFetch>[0]);

export {};
