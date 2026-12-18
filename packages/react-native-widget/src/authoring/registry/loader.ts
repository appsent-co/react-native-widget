// Async data loaders for the widget data-fetching model. A widget has no live
// runtime at display time, but it can refresh its own data: a loader runs as a
// headless pre-pass before render (iOS getTimeline / an Android Worker), may
// `await fetch(...)` (backed natively by URLSession / OkHttp via the host's
// `__RNW_FETCH` primitive), and returns plain data. That result is persisted as
// last-known-good and injected into the synchronous render as the `data` prop,
// keeping render a deterministic function of (data + props + WidgetStorage).
// Loading (async, may fetch) is separate from rendering (sync, pure):
// components do not fetch, they render the loaded data.

import { parseObject } from '../../runtime/jsonSafe';
import {
  normalizeColorScheme,
  normalizeConfig,
  normalizeFamily,
  normalizeFontScale,
  type ColorScheme,
  type WidgetFamily,
} from './renderContext';
import { loadStorageSnapshot } from './storage';

/** Context handed to a loader: the render props, a read-only WidgetStorage
 *  snapshot, the widget cell size (dp), the widget name, appearance/text-scale
 *  context, and (iOS) the configuration from an AppIntent-configurable widget.
 *  Everything the loader needs to decide WHAT to fetch (e.g. a configured city). */
export interface LoaderContext {
  props: Record<string, unknown>;
  storage: Record<string, unknown>;
  width?: number;
  height?: number;
  widget: string;
  family?: WidgetFamily;
  config?: Record<string, unknown>;
  colorScheme?: ColorScheme;
  fontScale?: number;
}

/** A data loader. May be async (the whole point) and may call `fetch`. Returns
 *  plain JSON-serializable data; throwing surfaces as `{ ok:false, error }` and
 *  the host renders last-known-good data instead. */
export type LoaderFn = (ctx: LoaderContext) => Promise<unknown> | unknown;

const loaders = new Map<string, LoaderFn>();

/**
 * Register a named data loader. Returns the name so it can be passed straight to
 * registerWidget:
 *   const weather = defineLoader('weather', async (ctx) => {
 *     const res = await fetch(`https://.../${ctx.config?.city ?? 'SF'}`);
 *     return await res.json();
 *   });
 *   registerWidget(WeatherWidget, 'default', { loader: weather });
 *
 * Registration happens when the bundle evaluates (at module top level), so the
 * same loader is available whenever the host boots the runtime to refresh.
 */
export function defineLoader(name: string, fn: LoaderFn): string {
  loaders.set(name, fn);
  return name;
}

/** Whether a loader is registered (diagnostics + the native skip-the-pass check). */
export function hasLoader(name: string): boolean {
  return loaders.has(name);
}

/** Names of all registered loaders (diagnostics / the missing-loader message). */
export function registeredLoaders(): string[] {
  return [...loaders.keys()];
}

/** Result envelope returned across the native boundary as a JSON string. `data`
 *  is the loaded value (to persist + inject); `error` carries a failure so the
 *  host can fall back to cached data. */
interface LoadResult {
  ok: boolean;
  data?: unknown;
  error?: string;
}

/**
 * Run a registered loader and return a Promise of the result envelope JSON. The
 * native host calls this (via `globalThis.__RNW_LOAD`), then drives the JS
 * microtask queue + any pending `__RNW_FETCH` completions until the Promise
 * settles (or a timeout fires). Never rejects — a throwing loader resolves to
 * `{ ok:false, error }` so the host can fall back to cached data.
 */
export function runLoader(name: string, ctxJson?: string): Promise<string> {
  const loader = loaders.get(name);
  if (!loader) {
    const known = registeredLoaders().join(', ') || '(none)';
    return Promise.resolve(
      JSON.stringify({ ok: false, error: `no loader "${name}". Registered: ${known}.` } satisfies LoadResult)
    );
  }

  const raw = parseObject(ctxJson, 'loader ctx');
  const storage =
    raw.storage && typeof raw.storage === 'object'
      ? (raw.storage as Record<string, unknown>)
      : {};
  // Load the snapshot so a loader can read getWidgetStorage(...) for config.
  loadStorageSnapshot(JSON.stringify(storage));

  const ctx: LoaderContext = {
    props: raw.props && typeof raw.props === 'object' ? (raw.props as Record<string, unknown>) : {},
    storage,
    width: typeof raw.width === 'number' ? raw.width : undefined,
    height: typeof raw.height === 'number' ? raw.height : undefined,
    widget: typeof raw.widget === 'string' ? raw.widget : '',
    family: normalizeFamily(raw.family),
    config: normalizeConfig(raw.config),
    colorScheme:
      raw.colorScheme === 'light' || raw.colorScheme === 'dark'
        ? normalizeColorScheme(raw.colorScheme)
        : undefined,
    fontScale:
      typeof raw.fontScale === 'number' && Number.isFinite(raw.fontScale) && raw.fontScale > 0
        ? normalizeFontScale(raw.fontScale)
        : undefined,
  };

  const fail = (prefix: string, e: unknown): string => {
    const msg = e instanceof Error ? e.message : String(e);
    // eslint-disable-next-line no-console
    console.error(`[react-native-widget] loader "${name}" ${prefix}: ${msg}`);
    return JSON.stringify({ ok: false, error: msg } satisfies LoadResult);
  };

  try {
    // Promise.resolve handles both async and sync loaders uniformly.
    return Promise.resolve(loader(ctx)).then(
      (data) =>
        JSON.stringify({ ok: true, data: data === undefined ? null : data } satisfies LoadResult),
      (err) => fail('rejected', err)
    );
  } catch (e) {
    // A synchronous throw before the promise chain even forms.
    return Promise.resolve(fail('threw', e));
  }
}
