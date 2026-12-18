import { errorMessage } from '../../runtime/errorMessage';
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

/** Result envelope returned across the native boundary as a JSON string. `data`
 *  is the loaded value (to persist + inject); `error` carries a failure so the
 *  host can fall back to cached data. */
interface LoadResult {
  ok: boolean;
  data?: unknown;
  error?: string;
}

/** The host falls back to cached data if a loader or its serialization fails. */
export async function runLoader(name: string, ctxJson?: string): Promise<string> {
  const loader = loaders.get(name);
  if (!loader) {
    const known = [...loaders.keys()].join(', ') || '(none)';
    return JSON.stringify({
      ok: false,
      error: `no loader "${name}". Registered: ${known}.`,
    } satisfies LoadResult);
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

  try {
    const data = await loader(ctx);
    return JSON.stringify({ ok: true, data: data ?? null } satisfies LoadResult);
  } catch (error) {
    const message = errorMessage(error);
    console.error(`[react-native-widget] loader "${name}" failed: ${message}`);
    return JSON.stringify({ ok: false, error: message } satisfies LoadResult);
  }
}
