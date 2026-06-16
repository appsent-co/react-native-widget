// Headless render orchestration the native host's `__RNW_WIDGET_RENDER`
// delegates to: reads the widget registry through `getWidget` /
// `registeredWidgetNames` and produces a serialized tree (with Yoga frames when
// a cell size is given).

import { createElement } from 'react';

import { computeLayout } from '../../layout';
import { renderWidgetOnce } from '../../reconciler/render';
import { resolveStyle } from '../../reconciler/resolveStyle';
import { parseObject, parseValue } from '../../runtime/jsonSafe';
import type { SerializedNode } from '../../reconciler/types';
import { loadStorageSnapshot } from './storage';
import {
  DEFAULT_WIDGET,
  getWidget,
  registeredWidgetNames,
} from './registerWidget';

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

/** Render options the native host passes alongside props: the widget cell size
 *  (dp) for the Yoga layout pass, and which registered widget to render. */
interface RenderOpts {
  width?: number;
  height?: number;
  widget?: string;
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
  storageJson?: string,
  dataJson?: string
): string {
  // Load WidgetStorage so components can read it synchronously during render.
  loadStorageSnapshot(storageJson);
  const props = parseObject(propsJson, 'props');
  const opts = parseObject(optsJson, 'opts') as RenderOpts;
  // The loader's result, injected as the `data` prop when present.
  const data = parseValue(dataJson, 'data');
  const widgetName = typeof opts.widget === 'string' ? opts.widget : DEFAULT_WIDGET;

  const Component = getWidget(widgetName);
  if (!Component) {
    const known = registeredWidgetNames().join(', ') || '(none)';
    return JSON.stringify(
      errorTree(
        `No widget registered for "${widgetName}". Registered: ${known}. ` +
          `Call registerWidget(Component) in your bundle entry.`
      )
    );
  }

  try {
    const componentProps = data !== undefined ? { ...props, data } : props;
    const tree = renderWidgetOnce(createElement(Component, componentProps));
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
