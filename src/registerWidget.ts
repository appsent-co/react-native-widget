// Widget registration + the headless render entry the native host calls.
//
// A bundle registers one (or more) root widget components via `registerWidget`.
// The native Hermes host then calls `globalThis.__RNW_WIDGET_RENDER(propsJson,
// widgetName?)` (wired in `headless.ts`), which renders the registered
// component to a serialized tree and returns it as a JSON string. Everything is
// a plain `string -> string` so the JS stays runtime-independent (see
// types.ts / serialize.ts).

import { createElement, type ComponentType } from 'react';

import { computeLayout } from './layout';
import { renderWidgetOnce } from './render';
import { loadStorageSnapshot } from './storage';
import type { SerializedNode } from './types';

export type WidgetComponent = ComponentType<Record<string, unknown>>;

/** Default key used when `registerWidget` is called without a name. A single
 *  app may ship several widgets (different sizes / providers); the native side
 *  selects one by name, defaulting to this. */
export const DEFAULT_WIDGET = 'default';

const registry = new Map<string, WidgetComponent>();

/**
 * Register a widget's root component. Call once at bundle top level:
 *   registerWidget(MyWidget)            // -> "default"
 *   registerWidget(SmallWidget, 'small')
 */
export function registerWidget(
  component: WidgetComponent,
  name: string = DEFAULT_WIDGET
): void {
  registry.set(name, component);
}

/** Build a tiny on-widget error card so failures are visible rather than a
 *  blank/zero-size widget. Shape matches what `WidgetRenderer` (Android)
 *  consumes; tags are arbitrary (the adapter doesn't lay out by tag). */
function errorTree(message: string): SerializedNode[] {
  return [
    {
      tag: 1,
      kind: 'element',
      type: 'View',
      props: { style: { padding: 12, backgroundColor: '#7F1D1D' } },
      children: [
        {
          tag: 2,
          kind: 'element',
          type: 'Text',
          props: { style: { color: '#FECACA', fontSize: 12 } },
          children: [{ tag: 3, kind: 'text', text: message }],
        },
      ],
    },
  ];
}

/** Render options the native host passes alongside props: the widget cell size
 *  (dp) for the Yoga layout pass, and which registered widget to render. */
interface RenderOpts {
  width?: number;
  height?: number;
  widget?: string;
}

function parseJsonObject(json: string | undefined, label: string): Record<string, unknown> {
  if (!json || json.length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(json);
    if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>;
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error(`[react-native-widget] bad ${label} JSON: ${String(e)}`);
  }
  return {};
}

/**
 * Render a registered widget to its serialized tree JSON, with Yoga frames
 * attached when a cell size is provided. Never throws: a parse or render
 * failure becomes an on-widget error card so the launcher always has something
 * to draw. This is the function `__RNW_WIDGET_RENDER` delegates to.
 */
export function renderRegisteredWidget(
  propsJson: string,
  optsJson?: string,
  storageJson?: string
): string {
  // Load WidgetStorage so components can read it synchronously during render.
  loadStorageSnapshot(storageJson);
  const props = parseJsonObject(propsJson, 'props');
  const opts = parseJsonObject(optsJson, 'opts') as RenderOpts;
  const widgetName = typeof opts.widget === 'string' ? opts.widget : DEFAULT_WIDGET;

  const Component = registry.get(widgetName);
  if (!Component) {
    const known = [...registry.keys()].join(', ') || '(none)';
    return JSON.stringify(
      errorTree(
        `No widget registered for "${widgetName}". Registered: ${known}. ` +
          `Call registerWidget(Component) in your bundle entry.`
      )
    );
  }

  try {
    const tree = renderWidgetOnce(createElement(Component, props));
    if (typeof opts.width === 'number' && typeof opts.height === 'number') {
      computeLayout(tree, opts.width, opts.height);
    }
    return JSON.stringify(tree);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // eslint-disable-next-line no-console
    console.error(`[react-native-widget] render failed: ${msg}`);
    return JSON.stringify(errorTree(`Render error: ${msg}`));
  }
}
