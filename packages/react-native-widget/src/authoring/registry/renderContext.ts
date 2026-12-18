// Render context — per-render host environment snapshot (colorScheme, fontScale,
// cell size, widget name, family, per-instance widget configuration). Follows
// the same synchronous "snapshot in" pattern as WidgetStorage (`storage.ts`):
// `renderRegisteredWidget` populates this from `optsJson` immediately before
// rendering so components can read it via `useColorScheme()` /
// `useWidgetContext()` / `useWidgetFamily()` / `useWidgetConfig()` with zero
// React Context boilerplate.

export type ColorScheme = 'light' | 'dark';

export type WidgetFamily =
  | 'systemSmall'
  | 'systemMedium'
  | 'systemLarge'
  | 'systemExtraLarge'
  | 'accessoryCircular'
  | 'accessoryRectangular'
  | 'accessoryInline'
  | (string & {});

export interface WidgetRenderContext {
  colorScheme: ColorScheme;
  fontScale: number;
  width?: number;
  height?: number;
  widget: string;
  family?: WidgetFamily;
  config?: Record<string, unknown>;
}

const DEFAULT_CONTEXT: WidgetRenderContext = {
  colorScheme: 'light',
  fontScale: 1,
  widget: 'default',
};

let currentContext: WidgetRenderContext = { ...DEFAULT_CONTEXT };

/** Normalize a raw colorScheme value from native opts/ctx into `'light' | 'dark'`. */
export function normalizeColorScheme(raw: unknown): ColorScheme {
  return raw === 'dark' ? 'dark' : 'light';
}

/** Normalize a raw fontScale value from native opts/ctx into a positive finite number. */
export function normalizeFontScale(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 1;
}

/** Normalize a raw family value from native opts/ctx into a non-empty string or undefined. */
export function normalizeFamily(raw: unknown): WidgetFamily | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Normalize a raw widget config object from native opts/ctx (plain non-array object). */
export function normalizeConfig(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  return raw as Record<string, unknown>;
}

/** Load the per-render environment snapshot. Internal — called by
 *  `renderRegisteredWidget` before invoking the React component. */
export function loadRenderContext(opts: {
  colorScheme?: unknown;
  fontScale?: unknown;
  width?: unknown;
  height?: unknown;
  widget: string;
  family?: unknown;
  config?: unknown;
}): WidgetRenderContext {
  currentContext = {
    colorScheme: normalizeColorScheme(opts.colorScheme),
    fontScale: normalizeFontScale(opts.fontScale),
    width: typeof opts.width === 'number' && Number.isFinite(opts.width) ? opts.width : undefined,
    height:
      typeof opts.height === 'number' && Number.isFinite(opts.height) ? opts.height : undefined,
    widget: opts.widget,
    family: normalizeFamily(opts.family),
    config: normalizeConfig(opts.config),
  };
  return currentContext;
}

/** Read the current widget color scheme (`'light'` or `'dark'`). Mirrors React
 *  Native's `useColorScheme()` for widget components. */
export function useColorScheme(): ColorScheme {
  return currentContext.colorScheme;
}

/** Read the current widget family (`'systemSmall'`, `'systemMedium'`,
 *  `'systemLarge'`, etc.), or `undefined` when not supplied by the host. */
export function useWidgetFamily(): WidgetFamily | undefined {
  return currentContext.family;
}

/** Read the current per-instance widget configuration (`ctx.config`), defaulting
 *  to an empty object `{}` when the widget is unconfigured. */
export function useWidgetConfig<
  T extends Record<string, unknown> = Record<string, unknown>,
>(): T {
  return (currentContext.config ?? {}) as T;
}

/** Read the full per-render widget context (`colorScheme`, `fontScale`, `width`,
 *  `height`, `widget`, `family`, `config`). */
export function useWidgetContext(): WidgetRenderContext {
  return currentContext;
}
