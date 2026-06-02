// WidgetStorage — the widget's persistent state. Follows the same
// "snapshot in, data out" contract as the renderer: the native host loads the
// persisted blob and passes it into a render/action call; reads happen against
// that in-memory snapshot (synchronous, no live bridge); writes during an
// action mark the snapshot dirty and the new state flows back out for the host
// to persist. Runtime-independent, so the deferred iOS host reuses it.
//
// Programming model (RSC-like): a component is a pure function of its props +
// WidgetStorage. It does NOT hold interaction state in useState — a tap fires a
// named action that mutates storage, the host persists it and re-renders, and
// the next render reads the new value.

let state: Record<string, unknown> = {};
let dirty = false;

/** Load the persisted snapshot before a render/action. Resets dirty. Internal —
 *  called by the render entry / action invoke wiring (headless.ts). */
export function loadStorageSnapshot(json?: string): void {
  state = {};
  dirty = false;
  if (json && json.length > 0) {
    try {
      const parsed: unknown = JSON.parse(json);
      if (parsed && typeof parsed === 'object') {
        state = parsed as Record<string, unknown>;
      }
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error(`[react-native-widget] bad storage JSON: ${String(e)}`);
    }
  }
}

/** The mutated state to persist, or null if nothing was written. Internal —
 *  the action invoke wiring returns this to the host. */
export function dumpStorageIfDirty(): Record<string, unknown> | null {
  return dirty ? state : null;
}

/** Read a value from WidgetStorage (in a component or an action handler). */
export function getWidgetStorage<T = unknown>(key: string, fallback?: T): T {
  return (
    Object.prototype.hasOwnProperty.call(state, key) ? state[key] : fallback
  ) as T;
}

/**
 * Write a value to WidgetStorage. Intended for action handlers — the new state
 * is persisted by the host after the action, then the widget re-renders. (A
 * write during render is honored in-memory but pointless: the render's snapshot
 * is discarded; only the action path persists.)
 */
export function setWidgetStorage(key: string, value: unknown): void {
  state[key] = value;
  dirty = true;
}
