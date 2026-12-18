import type { ComponentType } from 'react';

export type WidgetComponent = ComponentType<Record<string, unknown>>;

/** Default key used when `registerWidget` is called without a name. A single
 *  app may ship several widgets (different sizes / providers); the native side
 *  selects one by name, defaulting to this. */
export const DEFAULT_WIDGET = 'default';

/** Declarative refresh cadence. The native scheduler reads this (via
 *  `__RNW_WIDGET_POLICY`) and maps it to iOS TimelineReloadPolicy /
 *  Android WorkManager. Omitted defaults to `{ kind: 'never' }`
 *  (tap/app-push-only). */
export type RefreshPolicy =
  | { kind: 'never' }
  | { kind: 'after'; inMs: number }
  | { kind: 'periodic'; everyMs: number }
  | { kind: 'atDates'; dates: number[] };

/** Optional registration options. */
export interface RegisterWidgetOptions {
  /** Background refresh cadence. */
  refresh?: RefreshPolicy;
  /** Name of a data loader (see `defineLoader`) run as a headless pre-pass
   *  before render; its result is injected as the component's `data` prop. */
  loader?: string;
}

interface WidgetRegistration extends RegisterWidgetOptions {
  component: WidgetComponent;
}

const registry = new Map<string, WidgetRegistration>();

/**
 * Register a widget's root component. Call once at bundle top level:
 *   registerWidget(MyWidget)                       // -> "default"
 *   registerWidget(SmallWidget, 'small')
 *   registerWidget(Weather, 'weather', {
 *     loader: loadWeather,                          // defineLoader(...) name
 *     refresh: { kind: 'periodic', everyMs: 1_800_000 },
 *   })
 */
export function registerWidget(
  component: WidgetComponent,
  name: string = DEFAULT_WIDGET,
  options?: RegisterWidgetOptions
): void {
  registry.set(name, { component, loader: options?.loader, refresh: options?.refresh });
}

export function getWidget(name: string): WidgetComponent | undefined {
  return registry.get(name)?.component;
}

export function registeredWidgetNames(): string[] {
  return [...registry.keys()];
}

export function getWidgetPolicy(name: string): RefreshPolicy {
  return registry.get(name)?.refresh ?? { kind: 'never' };
}

export function getWidgetLoaderName(name: string): string | null {
  return registry.get(name)?.loader || null;
}
