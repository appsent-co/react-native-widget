import { createElement, type FC } from 'react';

import type { CommonProps } from './types';

/**
 * Build a React component that renders a host element with the given type name.
 * The `name` string becomes the reconciler `type` and flows through to the
 * serialized snapshot, where the native adapter dispatches on it (e.g. "View",
 * "Text" -> a RemoteViews primitive). Component files are one-liners:
 *   export const View = createWidgetComponent<ViewProps>('View');
 */
export function createWidgetComponent<P extends object>(
  name: string
): FC<P & CommonProps> {
  const Component: FC<P & CommonProps> = (props) =>
    createElement(name, props as Record<string, unknown>);
  Component.displayName = name;
  return Component;
}
