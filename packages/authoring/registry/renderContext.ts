// Render context — per-render host environment snapshot (colorScheme, fontScale,
// cell size, widget name). Follows the same synchronous "snapshot in" pattern as
// WidgetStorage (`storage.ts`): `renderRegisteredWidget` populates this from
// `optsJson` immediately before rendering so components can read it via
// `useColorScheme()` / `useWidgetContext()` with zero React Context boilerplate.

export type ColorScheme = 'light' | 'dark';

export interface WidgetRenderContext {
  colorScheme: ColorScheme;
  fontScale: number;
  width?: number;
  height?: number;
  widget: string;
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

/** Load the per-render environment snapshot. Internal — called by
 *  `renderRegisteredWidget` before invoking the React component. */
export function loadRenderContext(opts: {
  colorScheme?: unknown;
  fontScale?: unknown;
  width?: unknown;
  height?: unknown;
  widget: string;
}): WidgetRenderContext {
  currentContext = {
    colorScheme: normalizeColorScheme(opts.colorScheme),
    fontScale: normalizeFontScale(opts.fontScale),
    width: typeof opts.width === 'number' && Number.isFinite(opts.width) ? opts.width : undefined,
    height:
      typeof opts.height === 'number' && Number.isFinite(opts.height) ? opts.height : undefined,
    widget: opts.widget,
  };
  return currentContext;
}

/** Read the current widget color scheme (`'light'` or `'dark'`). Mirrors React
 *  Native's `useColorScheme()` for widget components. */
export function useColorScheme(): ColorScheme {
  return currentContext.colorScheme;
}

/** Read the full per-render widget context (`colorScheme`, `fontScale`, `width`,
 *  `height`, `widget`). */
export function useWidgetContext(): WidgetRenderContext {
  return currentContext;
}
