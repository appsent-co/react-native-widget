// Exercise the embedded render and action paths in a bare VM.
import { build } from 'esbuild';
import { bundleOptions, patchHermesInterop } from '../scripts/build-widget-bundle.mjs';
import { runWidgetBundle } from './widgetSandbox.mjs';

let failures = 0;
function check(label, cond) {
  // eslint-disable-next-line no-console
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`);
  if (!cond) failures++;
}

// 1. Bundle in memory (same options + Hermes-compat patch as the real build).
const result = await build(bundleOptions({ write: false }));
const code = patchHermesInterop(result.outputFiles[0].text);

const { sandbox, runtime, logs } = runWidgetBundle(code);
const bridgeKeys = Object.keys(sandbox).filter((key) => key.startsWith('__RNW'));
check('only one widget global', bridgeKeys.length === 1 && bridgeKeys[0] === '__RNWidget');
check('bundle leaves Node globals unset', !('global' in sandbox) && !('process' in sandbox));
check('runtime.render installed', typeof runtime.render === 'function');
check('no fetch polyfill without a transport', typeof sandbox.fetch === 'undefined');

sandbox.console.log('options', { width: 300 });
check('console forwards object arguments', logs.at(-1)?.message === 'options {"width":300}');

// 2. Call the render entry with props + cell size + storage, like the host.
//    The count comes from WidgetStorage, not props.
const { treeJson, error } = runtime.render(
  '{"greeting":"Hi widget"}',
  JSON.stringify({ width: 300, height: 200, widget: 'sample' }),
  '{"count":9}'
);
check('render succeeded', error === null);
check('treeJson is a string', typeof treeJson === 'string');

let tree;
try {
  tree = JSON.parse(treeJson);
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

// --- runtime.invokeAction runs the handler + mutates storage ----------------
check('runtime.invokeAction installed', typeof runtime.invokeAction === 'function');
// increment(amount:5) over storage {count:9} -> 14, returned in `state` to persist.
const actionJson = runtime.invokeAction('increment', '{"amount":5}', '{"count":9}');
const actionRes = JSON.parse(actionJson);
check(
  'invoke increments storage (result.count=14 + state.count=14)',
  actionRes.ok === true && actionRes.result?.count === 14 && actionRes.state?.count === 14
);
// Snapshot error count BEFORE the deliberate unknown-action call (which logs an
// expected error) so the "no error logs" check below only covers render/invoke.
const errorsBeforeNegativeTest = logs.filter((l) => l.level === 'error').length;
const missing = JSON.parse(runtime.invokeAction('nope', '{}'));
check('invoke of unknown action returns {ok:false}', missing.ok === false);

// 3. No-args / default props path also renders (mirrors host calling with "{}").
const def = runtime.render('{}', JSON.stringify({ widget: 'sample' }));
check('default render succeeded', def.error === null);
const defTree = JSON.parse(def.treeJson);
const defGreeting = defTree?.[0]?.children?.[0]?.children?.[0]?.text;
check('defaults render when props empty', defGreeting === 'Hello from React 👋');
const defCount = defTree?.[0]?.children?.[1]?.children?.[1]?.children?.[0]?.text;
check('count defaults to 0 with no storage', defCount === '0');

// 4. Sanity: nothing logged an error during render or the valid invoke (the
//    deliberate unknown-action call afterwards is excluded via the snapshot).
check(
  `no error logs during render/invoke (${errorsBeforeNegativeTest} errors)`,
  errorsBeforeNegativeTest === 0
);

// Exercise the same entry that ships to the native launcher and WidgetKit.
function focus(width, height, colorScheme, focusStep) {
  const result = runtime.render('{}', JSON.stringify({ widget: 'focus', width, height, colorScheme }),
    JSON.stringify({ focusStep }));
  check('Daily Focus renders at ' + width + 'x' + height, result.error === null);
  return JSON.parse(result.treeJson)[0];
}
const small = focus(160, 160, 'light', 0);
const medium = focus(329, 155, 'dark', 1);
const large = focus(329, 345, 'light', 3);
check('Daily Focus card links to the checklist', small.props.widgetURL === 'widgetexample://focus');
check('Daily Focus uses both custom faces', small.children[1].props.textRuns.map(run =>
  run.style.fontFamily).join(',') === 'Nunito-Regular,Nunito-ExtraBold');
check('Daily Focus adapts to theme and size',
  medium.props.style.backgroundColor !== small.props.style.backgroundColor &&
  medium.children[0].children.length > small.children[0].children.length &&
  large.children[2].children.length === 4);
const nextButton = small.children.at(-1);
check('Daily Focus has accessible progress, image and action',
  small.children[0].props.accessibilityLabel.includes('0 of 4') &&
  small.children[0].children[0].props.accessibilityHidden === true &&
  nextButton.props.accessibilityLabel === 'Complete Clear desk');
function finish(card, step) {
  const { name, params } = card.children.at(-1).props.action;
  const result = JSON.parse(runtime.invokeAction(name, JSON.stringify(params), JSON.stringify({ focusStep: step })));
  return result.ok ? result.state?.focusStep ?? step : undefined;
}
check('Daily Focus advances once even if a stale button is tapped', finish(small, 0) === 1 && finish(small, 1) === 1);
const complete = focus(160, 160, 'dark', finish(large, 3));
check('Daily Focus can restart', complete.children.at(-1).props.accessibilityLabel === 'Restart daily focus' &&
  finish(complete, 4) === 0);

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
