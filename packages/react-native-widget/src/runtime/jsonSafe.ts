// Arrays and primitives are valid loader data. Props and storage require records.
export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function parseObject(json: string | undefined, label: string): Record<string, unknown> {
  return asRecord(parseValue(json, label)) ?? {};
}

export function parseValue(json: string | undefined, label: string): unknown {
  if (!json) return undefined;
  try {
    return JSON.parse(json);
  } catch (error) {
    console.error(`[react-native-widget] bad ${label} JSON: ${String(error)}`);
    return undefined;
  }
}
