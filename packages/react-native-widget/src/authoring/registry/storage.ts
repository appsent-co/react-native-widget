// Every invocation starts with a fresh snapshot. Only actions send writes
// back to native storage.
let state: Record<string, unknown> = {};
let dirty = false;

export function loadStorageSnapshot(snapshot: Record<string, unknown>): void {
  state = snapshot;
  dirty = false;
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
