import {AppState, NativeEventEmitter, Platform, type TurboModule, TurboModuleRegistry} from 'react-native';
import {storagePrefix, widgetAssetUri} from './storageKeys';
import {compareAndRemoveWidgetState, getWidgetState, requireModule, type WidgetState} from './widgetCenter';

type Listener = (state: WidgetState) => void;
type Stop = () => void;
type EventModule = TurboModule & Pick<ReturnType<typeof requireModule>, 'addListener' | 'removeListeners'>;

const listeners = new Set<Listener>();
let stopObserving: Stop | undefined;

// Native events carry no data. Always read the latest persisted snapshot, including
// after resume (the OS can suspend the app and coalesce cross-process notifications).
function observe(select: (state: WidgetState) => WidgetState, listener: Listener): Stop {
  let previous: string | undefined;
  const update = (state: WidgetState) => {
    const snapshot = select(state);
    const json = JSON.stringify(snapshot);
    if (json === previous) return;
    previous = json;
    // A listener may mutate its copy. Keep other subscribers and adapters isolated.
    listener(JSON.parse(json) as WidgetState);
  };
  if (!stopObserving) {
    const module = Platform.OS === 'ios'
      ? TurboModuleRegistry.getEnforcing<EventModule>('RNWidgetStorageEvents')
      : requireModule();
    const refresh = () => {
      const state = getWidgetState();
      if (!state) return;
      for (const notify of listeners) {
        try {
          notify(state);
        } catch (error) {
          console.error('[react-native-widget] storage listener failed', error);
        }
      }
    };
    const events = new NativeEventEmitter(module).addListener('RNWidgetStorageChanged', refresh);
    const resume = AppState.addEventListener('change', next => {
      if (next === 'active') refresh();
    });
    stopObserving = () => { events.remove(); resume.remove(); };
  }

  listeners.add(update);
  const stop = () => {
    if (!listeners.delete(update) || listeners.size) return;
    stopObserving?.();
    stopObserving = undefined;
  };
  try {
    update(getWidgetState() ?? {});
  } catch (error) {
    stop();
    throw error;
  }
  return stop;
}

/** Immediately reports the shared snapshot, then reports changes until stopped. */
export function subscribeWidgetState(listener: Listener): Stop {
  return observe(state => state, listener);
}

/** Scoped app counterpart to createWidgetStorage in the widget bundle. */
export function createWidgetStore(widget: string, instanceId?: string) {
  const prefix = storagePrefix(widget, instanceId);
  function select(state: WidgetState): WidgetState {
    return Object.fromEntries(Object.entries(state)
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, value]) => [key.slice(prefix.length), value]));
  }
  return {
    get(): WidgetState {
      return select(getWidgetState() ?? {});
    },
    compareAndRemove(key: string, expected: unknown): Promise<boolean> {
      return compareAndRemoveWidgetState(prefix + key, expected);
    },
    async merge(patch: WidgetState, widgetId?: string): Promise<void> {
      const entries = Object.entries(patch).map(([key, value]) => [prefix + key, value]);
      await requireModule().mergeWidgetStateAsync(widgetId ?? null, JSON.stringify(Object.fromEntries(entries)));
    },
    subscribe(listener: Listener): Stop {
      return observe(select, listener);
    },
  };
}

export type WidgetStore = ReturnType<typeof createWidgetStore>;

/** Copy an existing local file into managed widget storage without passing bytes through JS. */
export async function saveWidgetAsset(name: string, sourceUri: string): Promise<string> {
  const uri = widgetAssetUri(name);
  await requireModule().saveWidgetAsset(name, sourceUri);
  return uri;
}

/** Resolve a name to a current local file URL for use by app-side file APIs. */
export async function getWidgetAsset(name: string): Promise<string | null> {
  widgetAssetUri(name);
  return requireModule().getWidgetAsset(name);
}

export async function removeWidgetAsset(name: string): Promise<void> {
  widgetAssetUri(name);
  await requireModule().removeWidgetAsset(name);
}
