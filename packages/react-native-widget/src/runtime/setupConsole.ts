import { bridge } from './bridge';

// Native logging takes one string. Format each console argument independently.
type LogLevel = 'log' | 'warn' | 'error' | 'info';

const nativeConsole = globalThis.console;

function formatArgument(value: unknown): string {
  if (value === null || typeof value !== 'object') return String(value);
  if (value instanceof Error) return value.stack || String(value);

  // Only an ancestor of the current object forms a cycle. A value repeated
  // by two siblings or passed twice on the same line should print twice.
  const ancestors: object[] = [];
  try {
    return JSON.stringify(value, function (_key, item) {
      if (item === null || typeof item !== 'object') return item;
      while (ancestors.length && ancestors[ancestors.length - 1] !== this) {
        ancestors.pop();
      }
      if (ancestors.includes(item)) return '[Circular]';
      ancestors.push(item);
      return item;
    }) ?? 'undefined';
  } catch {
    return '[object]';
  }
}

// Only wrap the console installed by the widget host. Keep Node's console intact.
if (bridge && nativeConsole) {
  const logger = (level: LogLevel) => (...args: unknown[]) => {
    nativeConsole[level](args.map(formatArgument).join(' '));
  };
  globalThis.console = {
    ...nativeConsole,
    log: logger('log'),
    warn: logger('warn'),
    error: logger('error'),
    info: logger('info'),
  };
}
