import { errorMessage } from '../../runtime/errorMessage';
import { asRecord, parseObject } from '../../runtime/jsonSafe';
import { readWidgetContext, type ColorScheme, type WidgetFamily } from './renderContext';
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
  platform?: 'ios' | 'android';
  osVersion?: string;
  fontScale?: number;
}

/** Load JSON-serializable data before the synchronous widget render. */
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
  const storage = asRecord(raw.storage) ?? {};
  loadStorageSnapshot(storage);

  const context: LoaderContext = {
    ...readWidgetContext(raw),
    widget: typeof raw.widget === 'string' ? raw.widget : '',
    props: asRecord(raw.props) ?? {},
    storage,
  };

  try {
    const data = await loader(context);
    return JSON.stringify({ ok: true, data: data ?? null } satisfies LoadResult);
  } catch (error) {
    const message = errorMessage(error);
    console.error(`[react-native-widget] loader "${name}" failed: ${message}`);
    return JSON.stringify({ ok: false, error: message } satisfies LoadResult);
  }
}
