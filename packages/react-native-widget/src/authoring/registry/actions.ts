import { errorMessage } from '../../runtime/errorMessage';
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

/** Synchronous actions return JSON immediately. The host pumps promises
 *  for async handlers and persists state only on success. */
export function invokeAction(
  name: string,
  paramsJson?: string,
  storageJson?: string
): string | Promise<string> {
  loadStorageSnapshot(parseObject(storageJson, 'storage'));
  const handler = handlers.get(name);
  if (!handler) {
    const known = [...handlers.keys()].join(', ') || '(none)';
    console.error(`[react-native-widget] no action "${name}". Registered: ${known}.`);
    return JSON.stringify({ ok: false, error: `no action "${name}"` } satisfies InvokeResult);
  }

  const serializeResult = (result: unknown): string => {
    const state = dumpStorageIfDirty();
    const response: InvokeResult = { ok: true, result: result ?? null };
    if (state !== null) response.state = state;
    return JSON.stringify(response);
  };

  const fail = (error: unknown): string => {
    const message = errorMessage(error);
    console.error(`[react-native-widget] action "${name}" failed: ${message}`);
    return JSON.stringify({ ok: false, error: message } satisfies InvokeResult);
  };

  try {
    const result = handler(parseObject(paramsJson, 'action params'));
    // Catch serialization errors as well as rejected handlers.
    return isThenable(result)
      ? Promise.resolve(result).then(serializeResult).catch(fail)
      : serializeResult(result);
  } catch (error) {
    return fail(error);
  }
}
