// Native callers treat an empty error string as success.
export function errorMessage(error: unknown): string {
  try {
    const message = error instanceof Error ? error.message || error.name : String(error);
    if (typeof message === 'string' && message.trim()) return message;
  } catch {
    // Some thrown objects have no string representation.
  }
  return 'Unknown widget error';
}
