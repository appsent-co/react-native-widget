// Named action handlers — the widget interaction model. A widget has no live
// runtime at display time, so interaction does NOT flow through callbacks; it
// flows through serializable **action descriptors** embedded in the tree. A tap
// boots a fresh one-shot Hermes in the app process, which evaluates the bundle
// (re-running the `defineAction` registrations) and calls
// `globalThis.__RNW_ACTIONS.invoke(name, paramsJson)` (wired in headless.ts).
//
// Programming model is RSC-like: a component is a pure function of its props /
// (soon) WidgetStorage; mutation flows out through these named actions, not
// through interaction-driven useState.

import { dumpStorageIfDirty, loadStorageSnapshot } from './storage';

/** Serializable reference to an action + its bound params. This is what an
 *  interactive component carries in its `action` prop; the serializer keeps it
 *  (plain data) and drops function props. Shape matches the Phase 0 convention. */
export interface ActionDescriptor {
  name: string;
  params: Record<string, unknown>;
}

/** An action handler. Receives the params the descriptor was created with.
 *  Sync for v1 (the one-shot invoke is synchronous); persisting results into
 *  WidgetStorage + the reload loop lands in Phase 3. */
export type ActionHandler = (params: Record<string, unknown>) => unknown;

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

/**
 * Run a registered action. Called by the native action path via
 * `globalThis.__RNW_ACTIONS.invoke`. Loads the WidgetStorage snapshot first so
 * the handler can read current state; if the handler writes (setWidgetStorage),
 * the new state comes back in `state` for the host to persist. Never throws —
 * failures come back as `{ ok: false, error }`.
 */
export function invokeAction(
  name: string,
  paramsJson?: string,
  storageJson?: string
): string {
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

  let params: Record<string, unknown> = {};
  if (paramsJson && paramsJson.length > 0) {
    try {
      const parsed: unknown = JSON.parse(paramsJson);
      if (parsed && typeof parsed === 'object') params = parsed as Record<string, unknown>;
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error(`[react-native-widget] bad action params JSON: ${String(e)}`);
    }
  }

  try {
    const result = handler(params);
    const state = dumpStorageIfDirty();
    const env: InvokeResult = { ok: true, result: result === undefined ? null : result };
    if (state !== null) env.state = state;
    return JSON.stringify(env);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // eslint-disable-next-line no-console
    console.error(`[react-native-widget] action "${name}" threw: ${msg}`);
    return JSON.stringify({ ok: false, error: msg } satisfies InvokeResult);
  }
}

/** Names of all registered actions (for diagnostics / the missing-action msg). */
export function registeredActions(): string[] {
  return [...handlers.keys()];
}
