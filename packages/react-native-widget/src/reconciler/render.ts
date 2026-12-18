import type { ReactNode } from 'react';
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
  updateContainer: (
    element: ReactNode | null,
    container: unknown,
    parentComponent: unknown,
    callback: unknown
  ) => void;
  updateContainerSync?: (
    element: ReactNode | null,
    container: unknown,
    parentComponent: unknown,
    callback: unknown
  ) => void;
  flushSyncWork?: () => void;
  flushSync?: (fn: () => void) => void;
}

function reportError(label: string, error: unknown): void {
  const e = error as { message?: unknown; stack?: unknown };
  const message = typeof e?.message === 'string' ? e.message : String(error);
  const stack = typeof e?.stack === 'string' ? `\n${e.stack}` : '';
  // eslint-disable-next-line no-console
  console.error(`[react-native-widget ${label}] ${message}${stack}`);
}

// Force a fully synchronous commit. A widget render must complete before we
// serialize and exit — there's no live loop to flush later. React 19 exposes
// updateContainerSync + flushSyncWork; older reconcilers expose flushSync.
function commitSync(root: unknown, element: ReactNode | null): void {
  if (typeof Reconciler.updateContainerSync === 'function') {
    Reconciler.updateContainerSync(element, root, null, null);
    Reconciler.flushSyncWork?.();
    return;
  }
  if (typeof Reconciler.flushSync === 'function') {
    Reconciler.flushSync(() =>
      Reconciler.updateContainer(element, root, null, null)
    );
    return;
  }
  Reconciler.updateContainer(element, root, null, null);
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
    1, // ConcurrentRoot
    null, // hydrationCallbacks
    false, // isStrictMode
    null, // concurrentUpdatesByDefault
    '', // identifierPrefix
    (e: unknown) => {
      if (!hasUncaught) {
        hasUncaught = true;
        uncaughtError = e;
      }
      reportError('uncaught', e);
    },
    (e: unknown) => reportError('caught', e),
    (e: unknown) => reportError('recoverable', e),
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
  const tree = serializeTree(container);
  commitSync(root, null); // unmount so effects/cleanup run, root is collectable
  return tree;
}
