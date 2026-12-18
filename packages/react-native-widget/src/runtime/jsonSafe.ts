// Safe JSON-parse helpers. On a parse failure they log a `bad <label> JSON`
// error (the `label` identifies the call site) and fall back to a safe value.

/** Parse a JSON string to a plain object. Returns `{}` when the input is
 *  absent, empty, invalid, or not an object. Logs a `bad <label> JSON` error
 *  on a parse failure. */
export function parseObject(
  json: string | undefined,
  label: string
): Record<string, unknown> {
  if (!json || json.length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(json);
    if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>;
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error(`[react-native-widget] bad ${label} JSON: ${String(e)}`);
  }
  return {};
}

/** Parse a JSON string to any value (not just an object — loader data may be an
 *  array or primitive). Returns `undefined` when absent/empty/invalid. Logs a
 *  `bad <label> JSON` error on a parse failure. */
export function parseValue(json: string | undefined, label: string): unknown {
  if (!json || json.length === 0) return undefined;
  try {
    return JSON.parse(json);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error(`[react-native-widget] bad ${label} JSON: ${String(e)}`);
    return undefined;
  }
}
