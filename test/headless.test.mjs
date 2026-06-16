// Proves the bundled widget runs end-to-end the way the native Hermes host
// runs it: bundle with esbuild, then evaluate the output in a bare `vm` context
// that mimics Hermes — only the globals the native host installs (`__RNW_log`,
// timers, `queueMicrotask`) plus ECMAScript built-ins; NO Node/DOM globals
// (`process`, `require`, `console`, `MessageChannel`, `performance`, `window`).
// If the bundle accidentally depends on a Node/browser global, it fails here
// instead of on-device.

import { build } from 'esbuild';
import vm from 'node:vm';
import { bundleOptions, patchHermesInterop } from '../scripts/build-widget-bundle.mjs';
import { createYogaLayoutFn } from './yogaExecutorNode.mjs';

let failures = 0;
function check(label, cond) {
  // eslint-disable-next-line no-console
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`);
  if (!cond) failures++;
}

// 1. Bundle in memory (same options + Hermes-compat patch as the real build).
const result = await build(bundleOptions({ write: false }));
const code = patchHermesInterop(result.outputFiles[0].text);

// 2. Build a Hermes-like sandbox. `vm.createContext({})` gives ECMAScript
//    built-ins only — we add exactly what RNWHermesHost installs before eval.
const logs = [];
const sandbox = {
  // String-only console bootstrap, mirroring the host's kBootstrap snippet.
  // The bundle's setupConsole.ts overrides this with rich formatting.
  __RNW_log: (level, message) => logs.push({ level, message }),
  console: {
    log: (m) => logs.push({ level: 'log', message: String(m) }),
    warn: (m) => logs.push({ level: 'warn', message: String(m) }),
    error: (m) => logs.push({ level: 'error', message: String(m) }),
    info: (m) => logs.push({ level: 'info', message: String(m) }),
  },
  // Hermes (withMicrotaskQueue) provides queueMicrotask; the host installs
  // setTimeout. Provide both. The render path is synchronous, so these should
  // not actually need to fire for a result to be produced.
  queueMicrotask: (fn) => queueMicrotask(fn),
  setTimeout: (fn, ms, ...a) => setTimeout(fn, ms, ...a),
  clearTimeout: (id) => clearTimeout(id),
  setInterval: (fn, ms, ...a) => setInterval(fn, ms, ...a),
  clearInterval: (id) => clearInterval(id),
  // The layout engine the bundle calls. On-device this is a native Yoga JSI
  // host fn; here it's the yoga-layout-backed equivalent (same IR contract).
  __RNW_YOGA_LAYOUT: createYogaLayoutFn(),
};
vm.createContext(sandbox);

// 3. Evaluate the bundle (installs globalThis.__RNW_WIDGET_RENDER).
vm.runInContext(code, sandbox, { filename: 'widget.bundle.js' });

check('bundle eval did not error', true); // reaching here means no throw
check(
  '__RNW_WIDGET_RENDER installed on global',
  typeof sandbox.__RNW_WIDGET_RENDER === 'function'
);

// 4. Call the render entry with props + cell size + storage, like the host.
//    The count comes from WidgetStorage, not props.
const json = sandbox.__RNW_WIDGET_RENDER(
  '{"greeting":"Hi widget"}',
  JSON.stringify({ width: 300, height: 200, widget: 'sample' }),
  '{"count":9}'
);
check('render returned a string', typeof json === 'string');

let tree;
try {
  tree = JSON.parse(json);
} catch (e) {
  check(`render output is valid JSON (${String(e)})`, false);
  tree = [];
}

check('tree is a non-empty array', Array.isArray(tree) && tree.length === 1);

const root = tree[0] ?? {};
check('root is an element View', root.kind === 'element' && root.type === 'View');
check(
  'root style survived render (color resolved to canonical rgba)',
  // Colors are resolved in JS before serialize, so #0F172A becomes the canonical
  // rgba(15,23,42,1) the natives read directly. Layout keys pass through.
  root.props?.style?.padding === 16 &&
    root.props?.style?.backgroundColor === 'rgba(15,23,42,1)'
);
check('root has 3 children', Array.isArray(root.children) && root.children.length === 3);

const greeting = root.children?.[0];
check('first child is Text', greeting?.kind === 'element' && greeting?.type === 'Text');
check(
  'greeting prop threaded through',
  greeting?.children?.[0]?.kind === 'text' &&
    greeting.children[0].text === 'Hi widget'
);

const row = root.children?.[1];
check('second child is a row View', row?.type === 'View' && row?.props?.style?.flexDirection === 'row');
const countText = row?.children?.[1]?.children?.[0];
check(
  'count read from WidgetStorage (9)',
  countText?.kind === 'text' && countText.text === '9'
);

// --- Layout pass: real Yoga frames attached to each node ---------------------
function frameOf(node, label) {
  const ok = node?.layout && typeof node.layout.width === 'number';
  check(`${label} has a Yoga layout frame`, !!ok);
  return ok ? node.layout : { left: 0, top: 0, width: 0, height: 0 };
}
const rootF = frameOf(root, 'root');
check('root stretches to cell width (300)', Math.round(rootF.width) === 300);
const greetF = frameOf(greeting, 'greeting Text');
check(
  'greeting positioned at root padding (16,16)',
  Math.round(greetF.left) === 16 && Math.round(greetF.top) === 16
);
check('greeting has non-zero measured size', greetF.width > 0 && greetF.height > 0);
const rowF = frameOf(row, 'row View');
check('row sits below greeting (vertical flow)', rowF.top > greetF.top + greetF.height - 1);
const labelF = frameOf(row?.children?.[0], '"Count:" Text');
const valueF = frameOf(row?.children?.[1], 'count value Text');
check('row lays children horizontally (value right of label)', valueF.left > labelF.left);

// --- Interactive Button carries a serialized action descriptor --------------
const button = root.children?.[2];
check('third child is a Button element', button?.kind === 'element' && button?.type === 'Button');
check(
  'Button carries action descriptor {name, params}',
  button?.props?.action?.name === 'increment' && button?.props?.action?.params?.amount === 1
);
const buttonF = frameOf(button, 'Button');
check('Button laid out below the row', buttonF.top > rowF.top + rowF.height - 1);

// --- __RNW_ACTIONS.invoke runs the handler + mutates storage ----------------
check('__RNW_ACTIONS.invoke installed', typeof sandbox.__RNW_ACTIONS?.invoke === 'function');
// increment(amount:5) over storage {count:9} -> 14, returned in `state` to persist.
const actionJson = sandbox.__RNW_ACTIONS.invoke('increment', '{"amount":5}', '{"count":9}');
const actionRes = JSON.parse(actionJson);
check(
  'invoke increments storage (result.count=14 + state.count=14)',
  actionRes.ok === true && actionRes.result?.count === 14 && actionRes.state?.count === 14
);
// Snapshot error count BEFORE the deliberate unknown-action call (which logs an
// expected error) so the "no error logs" check below only covers render/invoke.
const errorsBeforeNegativeTest = logs.filter((l) => l.level === 'error').length;
const missing = JSON.parse(sandbox.__RNW_ACTIONS.invoke('nope', '{}'));
check('invoke of unknown action returns {ok:false}', missing.ok === false);

// 5. No-args / default props path also renders (mirrors host calling with "{}").
const defJson = sandbox.__RNW_WIDGET_RENDER('{}', JSON.stringify({ widget: 'sample' }));
const defTree = JSON.parse(defJson);
const defGreeting = defTree?.[0]?.children?.[0]?.children?.[0]?.text;
check('defaults render when props empty', defGreeting === 'Hello from React 👋');
const defCount = defTree?.[0]?.children?.[1]?.children?.[1]?.children?.[0]?.text;
check('count defaults to 0 with no storage', defCount === '0');

// 6. Sanity: nothing logged an error during render or the valid invoke (the
//    deliberate unknown-action call afterwards is excluded via the snapshot).
check(
  `no error logs during render/invoke (${errorsBeforeNegativeTest} errors)`,
  errorsBeforeNegativeTest === 0
);

if (failures > 0) {
  // eslint-disable-next-line no-console
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
} else {
  // eslint-disable-next-line no-console
  console.log('\nAll headless-bundle checks passed ✅');
  // Real timers (scheduler fallback) may be pending; exit cleanly.
  process.exit(0);
}
