// Loaders and async actions can fetch through the native HTTP bridge.
// Install this subset of fetch only when the host provides host.fetch.

/** The JSON envelope `host.fetch` resolves to (the native side serializes the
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

export type NativeFetch = (url: string, optsJson: string) => Promise<string> | string;

export function installFetch(nativeFetch?: NativeFetch): void {
  const g = globalThis as unknown as { fetch?: FetchFn };
  if (!nativeFetch || typeof g.fetch === 'function') return;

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
        throw new Error(`host.fetch returned non-JSON: ${String(e)}`);
      }
      if (env.ok === false || typeof env.error === 'string') {
        throw new Error(env.error ?? `fetch failed (HTTP ${env.status ?? '?'})`);
      }
      return makeResponse(env);
    });
  };
}
