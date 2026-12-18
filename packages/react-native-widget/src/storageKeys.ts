// Both JS runtimes encode the scope identically. Each value gets its own
// top-level key so native action diffs can preserve unrelated concurrent edits.
export function storagePrefix(widget: string, instanceId?: string): string {
  if (typeof widget !== 'string' || !widget.trim() ||
      (instanceId !== undefined && (typeof instanceId !== 'string' || !instanceId.trim()))) {
    throw new Error('Widget and instance names must be non-empty strings');
  }
  return '@rnw/1/' + JSON.stringify([widget, instanceId ?? null]) + '/';
}

/** Stable across app updates, even when the iOS container path changes. */
export function widgetAssetUri(name: string): string {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(name)) {
    throw new Error('Expected a widget asset filename (1–128 letters, digits, dots, underscores or hyphens, starting with a letter or digit)');
  }
  return 'widget-asset://' + name;
}
