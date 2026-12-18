import type { ReactNode } from 'react';
import { ConcurrentRoot } from 'react-reconciler/constants';
import ReconcilerFactory from 'react-reconciler';

import { createHostConfig } from './createHostConfig';
import { serializeTree } from './serialize';
import type { Container, SerializedNode } from './types';

// The factory's parameter type drifts per minor version, so we keep the call
// site loose (see createHostConfig.ts for why the config itself is untyped).
const Reconciler = (
  ReconcilerFactory as unknown as (config: unknown) => ReconcilerInstance
)(createHostConfig());

interface ReconcilerInstance {
  createContainer: (...args: unknown[]) => unknown;
  updateContainerSync: (element: ReactNode, root: unknown, parent: null, callback: null) => void;
  flushSyncWork: () => void;
}

// The widget runtime has no event loop to finish pending React work after
// the native call returns. Always complete the commit before serialization.
function commitSync(root: unknown, element: ReactNode): void {
  Reconciler.updateContainerSync(element, root, null, null);
  Reconciler.flushSyncWork();
}

/**
 * Render a widget element tree once and return the serialized snapshot. Each
 * call is hermetic: a fresh container, deterministic tags (starting at 1), and
 * a teardown pass so component unmount/cleanup runs. The native widget host
 * calls into it on a widget update, gets a tree, translates it, and discards
 * the runtime.
 */
export function renderWidgetOnce(element: ReactNode): SerializedNode[] {
  const container: Container = { children: [], nextTag: 1 };
  let uncaughtError: unknown = null;
  let hasUncaught = false;
  const root = Reconciler.createContainer(
    container,
    ConcurrentRoot,
    null, // hydrationCallbacks
    false, // isStrictMode
    null, // concurrentUpdatesByDefault
    '', // identifierPrefix
    (e: unknown) => {
      if (!hasUncaught) {
        hasUncaught = true;
        uncaughtError = e;
      }
      console.error('[react-native-widget uncaught]', e);
    },
    (e: unknown) => console.error('[react-native-widget caught]', e),
    (e: unknown) => console.error('[react-native-widget recoverable]', e),
    null // transitionCallbacks
  );

  commitSync(root, element);
  if (hasUncaught) {
    try {
      commitSync(root, null);
    } catch {
      // ignore teardown errors after an uncaught render throw
    }
    throw uncaughtError;
  }
  try {
    return serializeTree(container);
  } finally {
    commitSync(root, null);
  }
}
