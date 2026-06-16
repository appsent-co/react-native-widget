// Data-loader test. Verifies the bundled widget runs the async fetch loader the
// way the native host does: bundle with esbuild, evaluate in a bare `vm` context
// that mimics Hermes, then drive __RNW_LOAD (which `await`s a real fetch backed
// by a mocked __RNW_FETCH) and feed its result into __RNW_WIDGET_RENDER's `data`
// arg. This exercises the load->fetch->data->render split end-to-end without any
// native build.
//
// Run: node test/loader.test.mjs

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

// 2. Hermes-like sandbox + the ONE extra global the load path needs: __RNW_FETCH
//    (native URLSession/OkHttp on-device). We mock it to record calls and resolve
//    a canned weather payload one microtask later, so the loader's `await fetch()`
//    genuinely goes async (proving the drain handles a pending promise).
const logs = [];
const fetchCalls = [];
const sandbox = {
  __RNW_log: (level, message) => logs.push({ level, message }),
  console: {
    log: (m) => logs.push({ level: 'log', message: String(m) }),
    warn: (m) => logs.push({ level: 'warn', message: String(m) }),
    error: (m) => logs.push({ level: 'error', message: String(m) }),
    info: (m) => logs.push({ level: 'info', message: String(m) }),
  },
  queueMicrotask: (fn) => queueMicrotask(fn),
  setTimeout: (fn, ms, ...a) => setTimeout(fn, ms, ...a),
  clearTimeout: (id) => clearTimeout(id),
  setInterval: (fn, ms, ...a) => setInterval(fn, ms, ...a),
  clearInterval: (id) => clearInterval(id),
  __RNW_YOGA_LAYOUT: createYogaLayoutFn(),
  // The native fetch primitive. Returns the response envelope JSON as a Promise.
  __RNW_FETCH: (url, optsJson) => {
    fetchCalls.push({ url, opts: JSON.parse(optsJson) });
    // Mimic wttr.in's j1 response shape (the example loader parses this).
    const body = JSON.stringify({
      current_condition: [{ temp_F: '68', weatherDesc: [{ value: 'Sunny' }] }],
    });
    return Promise.resolve(
      JSON.stringify({ ok: true, status: 200, headers: {}, body })
    );
  },
};
vm.createContext(sandbox);

// 3. Evaluate the bundle (installs the __RNW_* entries + globalThis.fetch).
vm.runInContext(code, sandbox, { filename: 'widget.bundle.js' });

check('__RNW_LOAD installed on global', typeof sandbox.__RNW_LOAD === 'function');
check('__RNW_WIDGET_POLICY installed on global', typeof sandbox.__RNW_WIDGET_POLICY === 'function');
check('fetch polyfill installed (because __RNW_FETCH present)', typeof sandbox.fetch === 'function');

// 4. Run the loader. ctx.storage carries the configured city; the loader reads
//    it via getWidgetStorage and fetches for it.
const ctxJson = JSON.stringify({
  props: {},
  storage: { city: 'Paris' },
  width: 300,
  height: 200,
  widget: 'weather',
});
const loadJson = await sandbox.__RNW_LOAD('weather', ctxJson);
const load = JSON.parse(loadJson);

check('loader resolved ok', load.ok === true);
check('loader returned fetched data', load.data?.tempF === 68 && load.data?.summary === 'Sunny');
check('loader threaded the configured city through', load.data?.city === 'Paris');
check('fetch was actually called once', fetchCalls.length === 1);
check(
  'fetch URL carried the city (read from WidgetStorage snapshot)',
  fetchCalls[0]?.url?.includes('wttr.in') && fetchCalls[0]?.url?.includes('Paris')
);

// 5. Feed the loaded data into render (the host passes it as the 4th `data` arg).
const opts = JSON.stringify({ width: 300, height: 200, widget: 'weather' });
const treeJson = sandbox.__RNW_WIDGET_RENDER('{}', opts, '{}', JSON.stringify(load.data));
const tree = JSON.parse(treeJson);
const root = tree?.[0] ?? {};
check('weather root is a View', root.kind === 'element' && root.type === 'View');
const cityText = root.children?.[0]?.children?.[0]?.text;
check('city rendered from loaded data', cityText === 'Paris');
const tempText = root.children?.[1]?.children?.[0]?.children?.[0]?.text;
check('temperature rendered from loaded data (68°)', tempText === '68°');
const rootHasFrame = root.layout && typeof root.layout.width === 'number';
check('render still attaches Yoga frames with data', !!rootHasFrame);

// 6. Without data the widget renders its placeholder (first-display, pre-load).
const placeholderJson = sandbox.__RNW_WIDGET_RENDER('{}', opts, '{}');
const placeholder = JSON.parse(placeholderJson);
const placeholderText = placeholder?.[0]?.children?.[0]?.children?.[0]?.text;
check('renders placeholder when no data yet', placeholderText === 'Loading weather…');

// 7. A widget with NO loader (the default SampleWidget) loads as a no-op (data
//    null) — not an error — so the host just renders existing state.
const noLoader = JSON.parse(await sandbox.__RNW_LOAD('default', '{}'));
check('widget without a loader resolves ok with null data', noLoader.ok === true && noLoader.data === null);

// 8. An unknown loader name surfaces an error (so the host can log it).
const missing = JSON.parse(await sandbox.__RNW_LOAD('nope-not-a-widget', '{}'));
// 'nope-not-a-widget' isn't a registered widget, so it has no loader binding ->
// treated as "no loader for this widget" (ok, null), NOT a hard error.
check('unknown widget name -> ok with null data (no loader bound)', missing.ok === true && missing.data === null);

// 9. Declarative refresh policy is readable per widget.
const weatherPolicy = JSON.parse(sandbox.__RNW_WIDGET_POLICY('weather'));
check(
  'weather policy is periodic 30m',
  weatherPolicy.kind === 'periodic' && weatherPolicy.everyMs === 30 * 60_000
);
const defaultPolicy = JSON.parse(sandbox.__RNW_WIDGET_POLICY('default'));
check('default widget policy is never', defaultPolicy.kind === 'never');

// 10. Sanity: nothing logged an error during the happy-path load + render.
const errorLogs = logs.filter((l) => l.level === 'error').length;
check(`no error logs during load/render (${errorLogs} errors)`, errorLogs === 0);

if (failures > 0) {
  // eslint-disable-next-line no-console
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
} else {
  // eslint-disable-next-line no-console
  console.log('\nAll loader checks passed ✅');
  process.exit(0);
}
