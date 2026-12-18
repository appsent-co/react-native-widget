// Named action handlers — the widget interaction model. A widget has no live
// runtime at display time, so interaction does NOT flow through callbacks; it
// flows through serializable action descriptors embedded in the tree. A tap
// boots a fresh one-shot Hermes in the app process, which evaluates the bundle
// (re-running the `defineAction` registrations) and calls
// `globalThis.__RNW_ACTIONS.invoke(name, paramsJson)`.
//
// A component is a pure function of its props; mutation flows out through these
// named actions, not through interaction-driven useState.

import { parseObject } from '../../runtime/jsonSafe';
import { dumpStorageIfDirty, loadStorageSnapshot } from './storage';

/** Serializable reference to an action + its bound params. This is what an
 *  interactive component carries in its `action` prop; the serializer keeps it
 *  (plain data) and drops function props. */
export interface ActionDescriptor {
  name: string;
  params: Record<string, unknown>;
}

/** An action handler. Receives the params the descriptor was created with.
 *  May be synchronous or async (returning a Promise and calling `await fetch()`
 *  when wired through the native async pump). */
export type ActionHandler = (params: Record<string, unknown>) => Promise<unknown> | unknown;

const handlers = new Map<string, ActionHandler>();

/**
 * Register a named action and get back a factory that produces its descriptor:
 *
 *   const increment = defineAction('increment', (p) => { ... });
 *   <Button action={increment({ amount: 1 })}>+1</Button>
 *
 * Registration happens when the bundle evaluates (module top level), so the
 * same handler is available both at render time and when a tap re-boots Hermes
 * to invoke it.
 */
export function defineAction(
  name: string,
  handler: ActionHandler
): (params?: Record<string, unknown>) => ActionDescriptor {
  handlers.set(name, handler);
  return (params = {}) => ({ name, params });
}

/** Result envelope returned across the native boundary as a JSON string. The
 *  optional `state` is the mutated WidgetStorage the host should persist. */
interface InvokeResult {
  ok: boolean;
  result?: unknown;
  error?: string;
  state?: Record<string, unknown>;
}

/** Check whether a value is Promise-like (thenable). */
function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

/**
 * Run a registered action. Called by the native action path via
 * `globalThis.__RNW_ACTIONS.invoke`. Loads the WidgetStorage snapshot first so
 * the handler can read current state; if the handler writes (setWidgetStorage),
 * the new state comes back in `state` for the host to persist.
 *
 * Sync handlers return a JSON string directly (zero async overhead, full
 * backwards compatibility). Async handlers (returning a Promise, e.g. calling
 * `await fetch(...)`) return a `Promise<string>` that the native host drives
 * through the async pump before reading the final `state`. Never throws or
 * rejects — failures come back as `{ ok: false, error }`.
 */
export function invokeAction(
  name: string,
  paramsJson?: string,
  storageJson?: string
): string | Promise<string> {
  loadStorageSnapshot(storageJson);

  const handler = handlers.get(name);
  if (!handler) {
    const known = [...handlers.keys()].join(', ') || '(none)';
    // eslint-disable-next-line no-console
    console.error(
      `[react-native-widget] no action "${name}". Registered: ${known}.`
    );
    return JSON.stringify({ ok: false, error: `no action "${name}"` } satisfies InvokeResult);
  }

  const params = parseObject(paramsJson, 'action params');

  const finishOk = (result: unknown): string => {
    const state = dumpStorageIfDirty();
    const env: InvokeResult = { ok: true, result: result === undefined ? null : result };
    if (state !== null) env.state = state;
    return JSON.stringify(env);
  };

  const finishErr = (prefix: string, e: unknown): string => {
    const msg = e instanceof Error ? e.message : String(e);
    // eslint-disable-next-line no-console
    console.error(`[react-native-widget] action "${name}" ${prefix}: ${msg}`);
    return JSON.stringify({ ok: false, error: msg } satisfies InvokeResult);
  };

  try {
    const result = handler(params);
    if (isThenable(result)) {
      return Promise.resolve(result).then(
        (resolved) => finishOk(resolved),
        (err) => finishErr('rejected', err)
      );
    }
    return finishOk(result);
  } catch (e) {
    return finishErr('threw', e);
  }
}

/** Names of all registered actions (for diagnostics / the missing-action msg). */
export function registeredActions(): string[] {
  return [...handlers.keys()];
}
