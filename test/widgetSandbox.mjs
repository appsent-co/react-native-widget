import vm from 'node:vm';
import { createYogaLayoutFn } from './yogaExecutorNode.mjs';

/** Evaluate a bundle with the host capabilities available in a fresh Hermes VM.
 *  No DOM, Node globals or fetch unless the bundle installs them. */
export function runWidgetBundle(code, host = {}, filename = 'widget.bundle.js') {
  const logs = [];
  const record = (level) => (message) => {
    logs.push({ level, message: String(message) });
  };
  const sandbox = vm.createContext({
    __RNWidget: { host: { layout: createYogaLayoutFn(), ...host } },
    console: {
      log: record('log'),
      warn: record('warn'),
      error: record('error'),
      info: record('info'),
    },
    queueMicrotask,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  });
  vm.runInContext(code, sandbox, { filename });
  return { sandbox, runtime: sandbox.__RNWidget.runtime, logs };
}
