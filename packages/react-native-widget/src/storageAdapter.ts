import type {WidgetState} from './widgetCenter';
import type {WidgetStore} from './widgetStore';

export interface WidgetStorageAdapter {
  /** Return a shallow patch, or null if the app has no data to import. */
  read(): WidgetState | null | Promise<WidgetState | null>;
  /** Persist the complete scoped snapshot, including an empty object after deletion. */
  write(state: WidgetState): void | Promise<void>;
}

/**
 * App-only synchronization with an existing persistence layer. The caller chooses
 * when to import app data so a stale copy cannot silently undo an offline tap.
 */
export function createWidgetStorageAdapter(store: WidgetStore, adapter: WidgetStorageAdapter) {
  // One queue per binding: an older slow save must never finish after a newer one.
  let pending = Promise.resolve();
  function enqueue(task: () => Promise<void>): Promise<void> {
    const next = pending.then(task);
    pending = next.catch(() => {});
    return next;
  }

  return {
    /** Import a patch. Keep keys changed by a widget during the asynchronous read. */
    pull(): Promise<void> {
      return enqueue(async () => {
        const before = store.get();
        const patch = await adapter.read();
        if (patch === null) return;
        if (typeof patch !== 'object' || Array.isArray(patch)) {
          throw new TypeError('Widget storage adapter must read a JSON object or null');
        }
        const latest = store.get();
        const changes = Object.entries(patch).filter(([key, value]) => {
          const current = JSON.stringify(latest[key]);
          if (JSON.stringify(before[key]) !== current) return false;
          return value === null
            ? Object.prototype.hasOwnProperty.call(latest, key)
            : current !== JSON.stringify(value);
        });
        if (changes.length) await store.merge(Object.fromEntries(changes));
      });
    },
    /** Export the current snapshot once. */
    push(): Promise<void> {
      return enqueue(async () => { await adapter.write(store.get()); });
    },
    /** Mirror the current snapshot and subsequent changes. Stop before changing accounts. */
    subscribe(onError: (error: unknown) => void): () => void {
      let active = true;
      const stop = store.subscribe(state => {
        void enqueue(async () => {
          if (active) await adapter.write(state);
        }).catch(onError);
      });
      return () => { active = false; stop(); };
    },
  };
}
