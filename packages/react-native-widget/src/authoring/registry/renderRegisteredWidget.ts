// Headless render orchestration the native host's `__RNW_WIDGET_RENDER`
// delegates to: reads the widget registry through `getWidget` /
// `registeredWidgetNames` and produces a serialized tree (with Yoga frames when
// a cell size is given).

import { createElement } from 'react';

import { computeLayout } from '../../layout';
import { renderWidgetOnce } from '../../reconciler/render';
import { resolveStyle } from '../../reconciler/resolveStyle';
import { errorMessage } from '../../runtime/errorMessage';
import { parseObject, parseValue } from '../../runtime/jsonSafe';
import type { SerializedNode } from '../../reconciler/types';
import { loadRenderContext, readWidgetContext } from './renderContext';
import { loadStorageSnapshot } from './storage';
import {
  DEFAULT_WIDGET,
  getWidget,
  registeredWidgetNames,
} from './registerWidget';

declare global {
  // eslint-disable-next-line no-var
  var __RNW_LAST_ERROR: string | null | undefined;
}

/** Record (or clear) the last render error so native hosts can reliably detect
 *  a failure for last-known-good (LKG) fallback + error hooks without changing
 *  `__RNW_WIDGET_RENDER`'s bare `SerializedNode[]` return contract. */
function setLastError(message: string | null): void {
  globalThis.__RNW_LAST_ERROR = message;
}

/** Build a tiny on-widget error card so failures are visible rather than a
 *  blank/zero-size widget. Shape matches what `WidgetRenderer` (Android)
 *  consumes; tags are arbitrary (the adapter doesn't lay out by tag). */
function errorTree(message: string): SerializedNode[] {
  // Built by hand rather than through serialization, so resolve its colors here
  // too: the error card must carry the same pre-resolved color form as every
  // other node.
  return [
    {
      tag: 1,
      kind: 'element',
      type: 'View',
      props: { style: resolveStyle({ padding: 12, backgroundColor: '#7F1D1D' }) },
      children: [
        {
          tag: 2,
          kind: 'element',
          type: 'Text',
          props: { style: resolveStyle({ color: '#FECACA', fontSize: 12 }) },
          children: [{ tag: 3, kind: 'text', text: message }],
        },
      ],
    },
  ];
}

/**
 * Render a registered widget to its serialized tree JSON, with Yoga frames
 * attached when a cell size is provided. Never throws: a parse or render
 * failure becomes an on-widget error card so the launcher always has something
 * to draw (and sets `globalThis.__RNW_LAST_ERROR` so production native hosts
 * can substitute a last-known-good snapshot and invoke their error hook).
 */
export function renderRegisteredWidget(
  propsJson: string,
  optsJson?: string,
  storageJson?: string,
  dataJson?: string
): string {
  setLastError(null);
  loadStorageSnapshot(parseObject(storageJson, 'storage'));
  const props = parseObject(propsJson, 'props');
  const options = parseObject(optsJson, 'opts');
  const data = parseValue(dataJson, 'data');
  const widgetName = typeof options.widget === 'string' ? options.widget : DEFAULT_WIDGET;
  const supplied = readWidgetContext(options);
  const context = loadRenderContext(widgetName, supplied);

  const Component = getWidget(widgetName);
  if (!Component) {
    const known = registeredWidgetNames().join(', ') || '(none)';
    const msg =
      `No widget registered for "${widgetName}". Registered: ${known}. ` +
      `Call registerWidget(Component) in your bundle entry.`;
    setLastError(msg);
    return JSON.stringify(errorTree(msg));
  }

  try {
    // Caller props override host options. Supplied loader data overrides props.data.
    for (const key of ['colorScheme', 'family', 'config'] as const) {
      if (supplied[key] !== undefined && !Object.prototype.hasOwnProperty.call(props, key)) {
        props[key] = supplied[key];
      }
    }
    if (data !== undefined) props.data = data;

    const tree = renderWidgetOnce(createElement(Component, props));
    if (context.width !== undefined && context.height !== undefined) {
      computeLayout(tree, context.width, context.height, { fontScale: context.fontScale });
    }
    return JSON.stringify(tree);
  } catch (e) {
    const msg = errorMessage(e);
    setLastError(msg);
    // eslint-disable-next-line no-console
    console.error(`[react-native-widget] render failed: ${msg}`);
    return JSON.stringify(errorTree(`Render error: ${msg}`));
  }
}
