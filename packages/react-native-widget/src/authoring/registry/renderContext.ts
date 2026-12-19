import { asRecord } from '../../runtime/jsonSafe';
import { DEFAULT_WIDGET } from './registerWidget';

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
  platform: 'ios' | 'android';
  osVersion?: string;
  colorScheme: ColorScheme;
  fontScale: number;
  width?: number;
  height?: number;
  widget: string;
  family?: WidgetFamily;
  config?: Record<string, unknown>;
}

const DEFAULT_CONTEXT: WidgetRenderContext = {
  platform: 'ios',
  colorScheme: 'light',
  fontScale: 1,
  widget: DEFAULT_WIDGET,
};

let currentContext: WidgetRenderContext = { ...DEFAULT_CONTEXT };

// Loaders receive only fields supplied by the host. Render hooks apply
// defaults below when the host omits appearance or font scale.
export function readWidgetContext(raw: Record<string, unknown>) {
  const { colorScheme, fontScale, width, height, family, config } = raw;
  return {
    platform: raw.platform === 'android' || raw.platform === 'ios' ? raw.platform : undefined,
    osVersion: typeof raw.osVersion === 'string' ? raw.osVersion : undefined,
    colorScheme: colorScheme === 'light' || colorScheme === 'dark' ? colorScheme : undefined,
    fontScale:
      typeof fontScale === 'number' && Number.isFinite(fontScale) && fontScale > 0
        ? fontScale
        : undefined,
    width: typeof width === 'number' && Number.isFinite(width) ? width : undefined,
    height: typeof height === 'number' && Number.isFinite(height) ? height : undefined,
    family: typeof family === 'string' ? family.trim() || undefined : undefined,
    config: asRecord(config),
  } as const;
}

export function loadRenderContext(
  widget: string,
  context: ReturnType<typeof readWidgetContext>
): WidgetRenderContext {
  currentContext = {
    ...context,
    platform: context.platform ?? DEFAULT_CONTEXT.platform,
    widget,
    colorScheme: context.colorScheme ?? DEFAULT_CONTEXT.colorScheme,
    fontScale: context.fontScale ?? DEFAULT_CONTEXT.fontScale,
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

/** Read the full per-render widget context (`platform`, `osVersion`, `colorScheme`, `fontScale`, `width`,
 *  `height`, `widget`, `family`, `config`). */
export function useWidgetContext(): WidgetRenderContext {
  return currentContext;
}
