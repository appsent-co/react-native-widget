// Run the bundled loader against a mock HTTP transport and render its result.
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

// 2. Mock the native transport and record the options sent by fetch.
const fetchCalls = [];
const { sandbox, runtime, logs } = runWidgetBundle(code, {
  async fetch(url, optsJson) {
    fetchCalls.push({ url, opts: JSON.parse(optsJson) });
    // Mimic wttr.in's j1 response shape (the example loader parses this).
    const body = JSON.stringify({
      current_condition: [{ temp_F: '68', weatherDesc: [{ value: 'Sunny' }] }],
    });
    return JSON.stringify({ ok: true, status: 200, headers: {}, body });
  },
});

check('runtime.load installed', typeof runtime.load === 'function');
check('runtime.getPolicy installed', typeof runtime.getPolicy === 'function');
check('fetch polyfill installed', typeof sandbox.fetch === 'function');

// 3. Run the loader. ctx.storage carries the configured city; the loader reads
//    it via getWidgetStorage and fetches for it.
const ctxJson = JSON.stringify({
  props: {},
  storage: { city: 'Paris' },
  width: 300,
  height: 200,
  widget: 'weather',
});
const loadJson = await runtime.load('weather', ctxJson);
const load = JSON.parse(loadJson);

check('loader resolved ok', load.ok === true);
check('loader returned fetched data', load.data?.tempF === 68 && load.data?.summary === 'Sunny');
check('loader threaded the configured city through', load.data?.city === 'Paris');
check('fetch was actually called once', fetchCalls.length === 1);
check(
  'fetch URL carried the city (read from WidgetStorage snapshot)',
  fetchCalls[0]?.url?.includes('wttr.in') && fetchCalls[0]?.url?.includes('Paris')
);

// 4. Feed the loaded data into render (the host passes it as the 4th `data` arg).
const opts = JSON.stringify({ width: 300, height: 200, widget: 'weather' });
const { treeJson, error } = runtime.render('{}', opts, '{}', JSON.stringify(load.data));
check('weather render succeeded', error === null);
const tree = JSON.parse(treeJson);
const root = tree?.[0] ?? {};
check('weather root is a View', root.kind === 'element' && root.type === 'View');
const cityText = root.children?.[0]?.children?.[0]?.text;
check('city rendered from loaded data', cityText === 'Paris');
const tempText = root.children?.[1]?.children?.[0]?.children?.[0]?.text;
check('temperature rendered from loaded data (68°)', tempText === '68°');
const rootHasFrame = root.layout && typeof root.layout.width === 'number';
check('render still attaches Yoga frames with data', !!rootHasFrame);

// 5. Without data the widget renders its placeholder (first-display, pre-load).
const pending = runtime.render('{}', opts, '{}');
check('placeholder render succeeded', pending.error === null);
const placeholder = JSON.parse(pending.treeJson);
const placeholderText = placeholder?.[0]?.children?.[0]?.children?.[0]?.text;
check('renders placeholder when no data yet', placeholderText === 'Loading weather…');

// 6. A widget with NO loader (the default SampleWidget) loads as a no-op (data
//    null) — not an error — so the host just renders existing state.
const noLoader = JSON.parse(await runtime.load('default', '{}'));
check('widget without a loader resolves ok with null data', noLoader.ok === true && noLoader.data === null);

// 7. An unregistered widget has no loader binding.
const missing = JSON.parse(await runtime.load('nope-not-a-widget', '{}'));
check('unknown widget name -> ok with null data (no loader bound)', missing.ok === true && missing.data === null);

// 8. Declarative refresh policy is readable per widget.
const weatherPolicy = JSON.parse(runtime.getPolicy('weather'));
check(
  'weather policy is periodic 30m',
  weatherPolicy.kind === 'periodic' && weatherPolicy.everyMs === 30 * 60_000
);
const defaultPolicy = JSON.parse(runtime.getPolicy('default'));
check('default widget policy is never', defaultPolicy.kind === 'never');

// 9. Sanity: nothing logged an error during the happy-path load + render.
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
