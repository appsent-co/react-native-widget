// Widget registration: the registries and their accessors. The render
// orchestration is in `renderRegisteredWidget.ts`, which reads these registries
// through the accessors below.
//
// A bundle registers one (or more) root widget components via `registerWidget`.
// The native Hermes host calls `globalThis.__RNW_WIDGET_RENDER(propsJson,
// widgetName?)` (wired in `headless.ts`), which renders the registered component
// to a serialized tree and returns it as a JSON string. Everything is a plain
// `string -> string` so the JS stays runtime-independent (see
// types.ts / serialize.ts).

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

const registry = new Map<string, WidgetComponent>();
const policyRegistry = new Map<string, RefreshPolicy>();
const loaderRegistry = new Map<string, string>();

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
  opts?: RegisterWidgetOptions
): void {
  registry.set(name, component);
  if (opts?.refresh) policyRegistry.set(name, opts.refresh);
  if (opts?.loader) loaderRegistry.set(name, opts.loader);
}

/** The component registered under `name`, or undefined. Read by the render
 *  orchestration in `renderRegisteredWidget.ts`. */
export function getWidget(name: string): WidgetComponent | undefined {
  return registry.get(name);
}

/** All registered widget names (diagnostics / the unknown-widget error card). */
export function registeredWidgetNames(): string[] {
  return [...registry.keys()];
}

/** The declared refresh policy for a widget (native scheduler reads this via
 *  `__RNW_WIDGET_POLICY`). Defaults to `{ kind: 'never' }`. */
export function getWidgetPolicy(name: string): RefreshPolicy {
  return policyRegistry.get(name) ?? { kind: 'never' };
}

/** The loader name bound to a widget, or null if it declared none. The native
 *  load pre-pass uses this to skip booting Hermes when there's nothing to load. */
export function getWidgetLoaderName(name: string): string | null {
  return loaderRegistry.get(name) ?? null;
}
