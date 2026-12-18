// Minimal `fetch` over the host-provided `__RNW_FETCH` primitive. A widget data
// loader (src/loader.ts) calls `fetch` during the headless load pre-pass; the
// native host backs `__RNW_FETCH` with URLSession (iOS) / OkHttp (Android) plus
// an async drain that waits for the round-trip. This is a deliberately tiny
// subset of WHATWG fetch — a loader needs `res.ok`, `res.status`, `res.json()`,
// `res.text()`; nothing more (no streaming, no AbortController, no FormData).
//
// Installed (by src/runtime/polyfills.ts) only when `__RNW_FETCH` exists — i.e.
// on the load path. The render and action one-shots never install it, so they
// stay fetch-free and synchronous.

/** The JSON envelope `__RNW_FETCH` resolves to (the native side serializes the
 *  response into this). `body` is the response text; a non-2xx with `ok:false`
 *  or an `error` string is surfaced as a rejected fetch. */
interface FetchEnvelope {
  ok?: boolean;
  status?: number;
  statusText?: string;
  headers?: Record<string, string>;
  body?: string;
  error?: string;
}

/** The init subset honored by the native primitive. */
interface RNWFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

/** WHATWG-Response-shaped just enough for loaders. A plain object, NOT a class:
 *  the vendored Hermes (0.12) parser rejects `var X = class {}` expressions, and
 *  the whole codebase deliberately uses factory functions over classes to stay
 *  Hermes-friendly (see the components / console shim). */
interface RNWResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly statusText: string;
  readonly headers: Record<string, string>;
  text(): Promise<string>;
  json(): Promise<unknown>;
}

function makeResponse(env: FetchEnvelope): RNWResponse {
  const status = typeof env.status === 'number' ? env.status : 0;
  const bodyText = typeof env.body === 'string' ? env.body : '';
  return {
    ok: env.ok ?? (status >= 200 && status < 300),
    status,
    statusText: typeof env.statusText === 'string' ? env.statusText : '',
    headers: env.headers ?? {},
    text: (): Promise<string> => Promise.resolve(bodyText),
    // Defer the parse into a microtask so a malformed body rejects the promise
    // rather than throwing synchronously out of `.json()`.
    json: (): Promise<unknown> =>
      Promise.resolve().then(() => JSON.parse(bodyText) as unknown),
  };
}

type FetchFn = (url: string, init?: RNWFetchInit) => Promise<RNWResponse>;

/** The globals this module reads/writes (its own typed view — avoids depending
 *  on the DOM lib's `fetch`/`Response` types, which the tsconfig doesn't load). */
export interface FetchGlobals {
  __RNW_FETCH?: (url: string, optsJson: string) => Promise<string> | string;
  fetch?: FetchFn;
}

/** Install `globalThis.fetch` backed by `__RNW_FETCH`, if the host provided the
 *  primitive and nothing else already defined `fetch`. No-op otherwise. */
export function installFetch(g: FetchGlobals): void {
  if (typeof g.__RNW_FETCH !== 'function' || typeof g.fetch === 'function') return;
  const nativeFetch = g.__RNW_FETCH;

  g.fetch = (url: string, init?: RNWFetchInit): Promise<RNWResponse> => {
    const optsJson = JSON.stringify({
      method: init?.method ?? 'GET',
      headers: init?.headers ?? {},
      body: init?.body,
    });
    // nativeFetch may return a Promise<string> (real host) or a string (a sync
    // mock); Promise.resolve normalizes both.
    return Promise.resolve(nativeFetch(String(url), optsJson)).then((envJson) => {
      let env: FetchEnvelope;
      try {
        env = JSON.parse(envJson) as FetchEnvelope;
      } catch (e) {
        throw new Error(`__RNW_FETCH returned non-JSON: ${String(e)}`);
      }
      if (env.ok === false || typeof env.error === 'string') {
        throw new Error(env.error ?? `fetch failed (HTTP ${env.status ?? '?'})`);
      }
      return makeResponse(env);
    });
  };
}
