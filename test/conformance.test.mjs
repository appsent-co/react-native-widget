// Conformance test: asserts that the current code reproduces every committed
// golden fixture under protocol/fixtures/. For each fixture it re-runs the real
// producer and deep-equals the live output against the committed file.
//
// Setup mirrors the fixture generator: same esbuild bundle, same yoga-layout
// engine wired as __RNW_YOGA_LAYOUT, same mocked __RNW_FETCH, same TS helpers
// (styleToYoga / measureText / actions / loader). The order of operations is
// load-bearing: defineAction / defineLoader mutate global registry state.
//
// Producers are re-run live rather than read from each fixture's _meta, which
// is a human-readable description string, not executable code. Every key except
// _meta is compared.
//
// If a fixture does not match current code, regenerate it (`pnpm fixtures`)
// after confirming the source change was intended.
//
// Run: node test/conformance.test.mjs   (or: pnpm conformance)

import { build } from 'esbuild';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { bundleOptions, patchHermesInterop } from '../scripts/build-widget-bundle.mjs';
import { buildTimerTree } from '../scripts/timerFixture.mjs';
import { buildImageTree } from '../scripts/imageFixture.mjs';
import { createYogaLayoutFn } from './yogaExecutorNode.mjs';

import { styleToYoga } from '../packages/react-native-widget/src/layout/style.ts';
import { measureText } from '../packages/react-native-widget/src/layout/measureText.ts';
import { defineAction, invokeAction } from '../packages/react-native-widget/src/authoring/registry/actions.ts';
import { defineLoader, runLoader } from '../packages/react-native-widget/src/authoring/registry/loader.ts';
import { resolveColor, resolveStyle } from '../packages/react-native-widget/src/reconciler/resolveStyle.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIX = resolve(root, 'protocol/fixtures');

let pass = 0;
let fail = 0;

function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return a === b;
  if (typeof a !== 'object') {
    // NaN is not equal to itself.
    return a !== a && b !== b;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!deepEqual(a[k], b[k])) return false;
  }
  return true;
}

function readFixture(relPath) {
  return JSON.parse(readFileSync(resolve(FIX, relPath), 'utf8'));
}

/** Strip the documentation-only `_meta` key for comparison. */
function withoutMeta(obj) {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  const { _meta, ...rest } = obj;
  return rest;
}

/** Find the first differing path between live & expected (best-effort hint). */
function diffPath(a, b, path = '') {
  if (deepEqual(a, b)) return null;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return `${path || '(root)'}: live=${JSON.stringify(a)} expected=${JSON.stringify(b)}`;
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    const d = diffPath(a?.[k], b?.[k], path ? `${path}.${k}` : k);
    if (d) return d;
  }
  return `${path || '(root)'}: shape mismatch`;
}

/**
 * Compare the live producer output against the committed fixture (minus _meta).
 * `relPath` is the fixture path; `live` is the freshly-produced object.
 */
function conform(relPath, live) {
  let expected;
  try {
    expected = withoutMeta(readFixture(relPath));
  } catch (e) {
    fail++;
    console.log(`FAIL  ${relPath}  (could not read fixture: ${e.message})`);
    return;
  }
  // Round-trip the live value through JSON to match how the fixture was
  // written: this drops `undefined`-valued keys exactly as the committed file
  // does, so the compare reflects the on-disk wire shape.
  const got = JSON.parse(JSON.stringify(withoutMeta(live)));
  if (deepEqual(got, expected)) {
    pass++;
    console.log(`PASS  ${relPath}`);
  } else {
    fail++;
    console.log(`FAIL  ${relPath}`);
    console.log(`      first diff -> ${diffPath(got, expected)}`);
  }
}

// 1. Build + evaluate the bundle in a Hermes-like vm sandbox.
const result = await build(bundleOptions({ write: false }));
const code = patchHermesInterop(result.outputFiles[0].text);

const FETCH_BODY = JSON.stringify({
  current_condition: [{ temp_F: '68', weatherDesc: [{ value: 'Sunny' }] }],
});
const fetchCalls = [];

const sandbox = {
  __RNW_log: () => {},
  console: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} },
  queueMicrotask: (fn) => queueMicrotask(fn),
  setTimeout: (fn, ms, ...a) => setTimeout(fn, ms, ...a),
  clearTimeout: (id) => clearTimeout(id),
  setInterval: (fn, ms, ...a) => setInterval(fn, ms, ...a),
  clearInterval: (id) => clearInterval(id),
  __RNW_YOGA_LAYOUT: createYogaLayoutFn(),
  __RNW_FETCH: (url, optsJson) => {
    fetchCalls.push({ url, optsJson });
    return Promise.resolve(
      JSON.stringify({ ok: true, status: 200, headers: {}, body: FETCH_BODY })
    );
  },
};
vm.createContext(sandbox);
vm.runInContext(code, sandbox, { filename: 'widget.bundle.js' });

// 2. nodes/*.json — __RNW_WIDGET_RENDER output (including Yoga frames).
{
  const propsJson = '{}';
  const optsJson = JSON.stringify({ width: 300, height: 200 });
  const storageJson = '{}';
  const tree = JSON.parse(sandbox.__RNW_WIDGET_RENDER(propsJson, optsJson, storageJson));
  conform('nodes/sample.json', { args: { propsJson, optsJson, storageJson }, tree });
}
{
  const propsJson = '{}';
  const optsJson = '{}';
  const storageJson = '{}';
  const tree = JSON.parse(sandbox.__RNW_WIDGET_RENDER(propsJson, optsJson, storageJson));
  conform('nodes/sample-no-layout.json', { args: { propsJson, optsJson, storageJson }, tree });
}
{
  const propsJson = '{}';
  const optsJson = JSON.stringify({ width: 300, height: 200, widget: 'weather' });
  const storageJson = '{}';
  const dataJson = JSON.stringify({ city: 'Paris', tempF: 68, summary: 'Sunny' });
  const tree = JSON.parse(sandbox.__RNW_WIDGET_RENDER(propsJson, optsJson, storageJson, dataJson));
  conform('nodes/weather.json', { args: { propsJson, optsJson, storageJson, dataJson }, tree });
}
{
  const propsJson = '{}';
  const optsJson = JSON.stringify({ width: 300, height: 200, widget: 'weather' });
  const storageJson = '{}';
  const tree = JSON.parse(sandbox.__RNW_WIDGET_RENDER(propsJson, optsJson, storageJson));
  conform('nodes/weather-placeholder.json', { args: { propsJson, optsJson, storageJson }, tree });
}
{
  const propsJson = '{}';
  const optsJson = JSON.stringify({ width: 300, height: 200, widget: 'does-not-exist' });
  const storageJson = '{}';
  const tree = JSON.parse(sandbox.__RNW_WIDGET_RENDER(propsJson, optsJson, storageJson));
  conform('nodes/error-unknown-widget.json', { args: { propsJson, optsJson, storageJson }, tree });
}
// Timer node: the self-ticking clock leaf. Its wire shape is type:'Timer'
// carrying {to|from, style} plus a measured-leaf frame. Both natives map this
// to a self-updating view that never triggers a reload.
{
  const tree = buildTimerTree();
  conform('nodes/timer.json', { cell: { width: 300, height: 200 }, tree });
}
// Image node: a static image leaf. Its wire shape is type:'Image' carrying
// {source, resizeMode, style} plus a measured-leaf frame sized by the explicit
// style (48x48), overriding the source's 16x16 display size. Both natives paint
// the decoded data-URI bytes into that frame.
{
  const tree = buildImageTree();
  conform('nodes/image.json', { cell: { width: 300, height: 200 }, tree });
}

// 3. yoga/*.json — YogaLayoutInput -> Frame[] from yoga-layout.
const yogaEngine = createYogaLayoutFn();
const yogaCases = [
  {
    file: 'row-two-children',
    input: {
      root: 0,
      width: 200,
      height: 100,
      nodes: [
        { style: { flexDirection: 2, width: 200, height: 100 }, children: [1, 2] },
        { style: { width: 50, height: 40 }, children: [] },
        { style: { flexGrow: 1, flexShrink: 1, flexBasis: 0 }, children: [] },
      ],
    },
  },
  {
    file: 'column-basic',
    input: {
      root: 0,
      width: 200,
      height: 100,
      nodes: [
        { style: { flexDirection: 0, width: 200, height: 100 }, children: [1, 2] },
        { style: { flexGrow: 1, flexShrink: 1, flexBasis: 0 }, children: [] },
        { style: { flexGrow: 1, flexShrink: 1, flexBasis: 0 }, children: [] },
      ],
    },
  },
  {
    file: 'column-padding',
    input: {
      root: 0,
      width: 200,
      height: 100,
      nodes: [
        { style: { flexDirection: 0, width: 200, height: 100, padding: { all: 10 } }, children: [1] },
        { style: { flexGrow: 1, flexShrink: 1, flexBasis: 0 }, children: [] },
      ],
    },
  },
  {
    file: 'nested-row-in-column',
    input: {
      root: 0,
      width: 200,
      height: 100,
      nodes: [
        { style: { flexDirection: 0, width: 200, height: 100 }, children: [1] },
        {
          style: { flexDirection: 2, flexGrow: 1, flexShrink: 1, flexBasis: 0, justifyContent: 1, alignItems: 2 },
          children: [2, 3],
        },
        { style: { width: 40, height: 40 }, children: [] },
        { style: { width: 40, height: 40 }, children: [] },
      ],
    },
  },
  {
    file: 'text-leaf-estimate',
    input: {
      root: 0,
      width: 200,
      height: 100,
      nodes: [
        { style: { flexDirection: 0, width: 200, height: 100 }, children: [1] },
        { style: { width: 39, height: 19 }, children: [] },
      ],
    },
  },
  {
    file: 'percent-and-margin',
    input: {
      root: 0,
      width: 200,
      height: 100,
      nodes: [
        { style: { flexDirection: 0, width: 200, height: 100 }, children: [1] },
        { style: { width: '50%', height: 30, margin: { all: 8 } }, children: [] },
      ],
    },
  },
];
for (const c of yogaCases) {
  const frames = yogaEngine(c.input);
  conform(`yoga/${c.file}.json`, { input: c.input, frames });
}

// 4. text-measure.json — measureText() inputs -> outputs.
{
  const cases = [
    { text: 'Hello', fontSize: undefined },
    { text: 'Weather Today', fontSize: 20 },
    { text: '72°', fontSize: 28 },
    { text: 'Line1\nLine2', fontSize: 16 },
    { text: '', fontSize: 14 },
  ];
  const results = cases.map((c) => ({
    input: c.fontSize === undefined ? { text: c.text } : { text: c.text, fontSize: c.fontSize },
    output: c.fontSize === undefined ? measureText(c.text) : measureText(c.text, c.fontSize),
  }));
  conform('text-measure.json', { cases: results });
}

// 5. styles/*.json — styleToYoga() inputs -> YogaStyleIR.
const styleCases = [
  { file: 'flex-shorthand', input: { flex: 1 } },
  { file: 'flex-longhand-overrides', input: { flex: 1, flexGrow: 3, flexShrink: 0, flexBasis: 12 } },
  { file: 'row-justify-align', input: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' } },
  { file: 'padding-shorthand-family', input: { padding: 16, paddingHorizontal: 8, paddingTop: 4 } },
  { file: 'lengths-percent-auto', input: { width: '50%', height: 30, maxWidth: 'auto', minHeight: 10 } },
  { file: 'position-absolute-insets', input: { position: 'absolute', top: 4, left: 8, right: 2 } },
  { file: 'gap-family', input: { gap: 10, rowGap: 4, columnGap: 6 } },
  {
    file: 'visual-keys-dropped',
    input: { backgroundColor: '#0F172A', color: '#FFFFFF', fontSize: 18, borderRadius: 8, foo: 'bar' },
  },
];
for (const c of styleCases) {
  conform(`styles/${c.file}.json`, { input: c.input, ir: styleToYoga(c.input) });
}

// borderRadius wire contract: resolveStyle keeps the non-color `borderRadius`
// verbatim (only color keys are canonicalised). This is the value both natives
// read — iOS cornerRadius and Android setViewOutlinePreferredRadius.
{
  const input = { backgroundColor: '#1D4ED8', borderRadius: 12, foo: 'bar' };
  conform('styles/border-radius-passthrough.json', { input, resolved: resolveStyle(input) });
}

// 6. envelopes/*.json — invokeAction / __RNW_LOAD / fetch round-trips.
//    Order matters: defineAction/defineLoader mutate global registry state, so
//    these cases must run in this exact sequence.
{
  const name = 'increment';
  const paramsJson = '{"amount":5}';
  const storageJson = '{"count":9}';
  const envelope = JSON.parse(sandbox.__RNW_ACTIONS.invoke(name, paramsJson, storageJson));
  conform('envelopes/invoke-increment.json', { args: { name, paramsJson, storageJson }, envelope });
}
{
  const name = 'does-not-exist';
  const paramsJson = '{}';
  const storageJson = '{}';
  const envelope = JSON.parse(sandbox.__RNW_ACTIONS.invoke(name, paramsJson, storageJson));
  conform('envelopes/invoke-unknown.json', { args: { name, paramsJson, storageJson }, envelope });
}
{
  // Read-only action: no storage write.
  defineAction('readonly', (p) => ({ echo: p }));
  const name = 'readonly';
  const paramsJson = '{"x":1}';
  const envelope = JSON.parse(invokeAction(name, paramsJson));
  conform('envelopes/invoke-no-write.json', { args: { name, paramsJson }, envelope });
}
{
  const widgetName = 'weather';
  const ctxJson = JSON.stringify({
    props: {},
    storage: { city: 'Paris' },
    width: 300,
    height: 200,
    widget: 'weather',
  });
  const before = fetchCalls.length;
  const envelope = JSON.parse(await sandbox.__RNW_LOAD(widgetName, ctxJson));
  const fetchCall = fetchCalls[before];
  conform('envelopes/load-weather.json', {
    args: { widgetName, ctxJson },
    mockedFetchEnvelope: { ok: true, status: 200, headers: {}, body: FETCH_BODY },
    sentToNativeFetch: fetchCall ? { url: fetchCall.url, optsJson: fetchCall.optsJson } : null,
    envelope,
  });
}
{
  const widgetName = 'default';
  const ctxJson = '{}';
  const envelope = JSON.parse(await sandbox.__RNW_LOAD(widgetName, ctxJson));
  conform('envelopes/load-no-loader.json', { args: { widgetName, ctxJson }, envelope });
}
{
  const widgetName = 'nope-not-a-widget';
  const ctxJson = '{}';
  const envelope = JSON.parse(await sandbox.__RNW_LOAD(widgetName, ctxJson));
  conform('envelopes/load-unknown-widget.json', { args: { widgetName, ctxJson }, envelope });
}
{
  // Unregistered loader name. Register 'weather' first so the "Registered:"
  // list in the error message is deterministic.
  defineLoader('weather', async () => ({}));
  const name = 'ghost';
  const envelope = JSON.parse(await runLoader(name));
  conform('envelopes/load-unknown-loader.json', { args: { name, ctxJson: undefined }, envelope });
}
{
  // fetch success: drive globalThis.fetch over the mocked __RNW_FETCH.
  const before = fetchCalls.length;
  const res = await sandbox.fetch('https://example.test/api', {
    method: 'POST',
    headers: { a: 'b' },
    body: 'p',
  });
  const sent = fetchCalls[before];
  const body = await res.json();
  conform('envelopes/fetch-success.json', {
    sentToNativeFetch: { url: sent.url, optsJson: sent.optsJson },
    mockedFetchEnvelope: { ok: true, status: 200, headers: {}, body: FETCH_BODY },
    response: { ok: res.ok, status: res.status, statusText: res.statusText, headers: res.headers },
    jsonBody: body,
  });
}
{
  // fetch failure: a separate sandbox whose __RNW_FETCH returns {ok:false}.
  const failSandbox = {
    __RNW_log: () => {},
    console: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} },
    queueMicrotask: (fn) => queueMicrotask(fn),
    setTimeout: (fn, ms, ...a) => setTimeout(fn, ms, ...a),
    clearTimeout: (id) => clearTimeout(id),
    setInterval: (fn, ms, ...a) => setInterval(fn, ms, ...a),
    clearInterval: (id) => clearInterval(id),
    __RNW_YOGA_LAYOUT: createYogaLayoutFn(),
    __RNW_FETCH: () => Promise.resolve(JSON.stringify({ ok: false, error: 'boom' })),
  };
  vm.createContext(failSandbox);
  vm.runInContext(code, failSandbox, { filename: 'widget.bundle.js' });
  let rejectedWith = null;
  try {
    await failSandbox.fetch('https://example.test/fail', { method: 'GET', headers: {} });
  } catch (e) {
    rejectedWith = e instanceof Error ? e.message : String(e);
  }
  conform('envelopes/fetch-error.json', {
    mockedFetchEnvelope: { ok: false, error: 'boom' },
    rejected: true,
    error: rejectedWith,
  });
}

// 7. abi/*.json — the call+return shapes from the ABI spec (round-trips).
{
  const args = ['{"greeting":"On-device 👋"}', JSON.stringify({ width: 300, height: 200 }), '{"count":9}'];
  const ret = JSON.parse(sandbox.__RNW_WIDGET_RENDER(...args));
  conform('abi/render-default-basic.json', {
    fn: '__RNW_WIDGET_RENDER',
    direction: 'outbound (native calls JS)',
    argOrder: ['propsJson', 'optsJson', 'storageJson', 'dataJson?'],
    args,
    returnIsBareArray: Array.isArray(ret),
    return: ret,
  });
}
{
  const args = [
    '{}',
    JSON.stringify({ width: 300, height: 200, widget: 'weather' }),
    '{}',
    JSON.stringify({ city: 'Paris', tempF: 68, summary: 'Sunny' }),
  ];
  const ret = JSON.parse(sandbox.__RNW_WIDGET_RENDER(...args));
  conform('abi/render-with-data-4arg.json', {
    fn: '__RNW_WIDGET_RENDER',
    direction: 'outbound (native calls JS)',
    argOrder: ['propsJson', 'optsJson', 'storageJson', 'dataJson'],
    args,
    returnIsBareArray: Array.isArray(ret),
    return: ret,
  });
}
{
  const args = ['increment', '{"amount":7}', '{"count":0}'];
  const ret = JSON.parse(sandbox.__RNW_ACTIONS.invoke(...args));
  conform('abi/invoke-with-state.json', {
    fn: '__RNW_ACTIONS.invoke',
    direction: 'outbound (native calls JS)',
    argOrder: ['name', 'paramsJson', 'storageJson'],
    args,
    returnIsEnvelope: !Array.isArray(ret) && typeof ret === 'object',
    return: ret,
  });
}
{
  const args = ['weather', JSON.stringify({ storage: { city: 'Paris' }, width: 300, height: 200, widget: 'weather' })];
  const ret = JSON.parse(await sandbox.__RNW_LOAD(...args));
  conform('abi/load-weather.json', {
    fn: '__RNW_LOAD',
    direction: 'outbound (native calls JS), async',
    argOrder: ['widgetName', 'ctxJson'],
    args,
    returnIsEnvelope: !Array.isArray(ret) && typeof ret === 'object',
    return: ret,
  });
}
{
  const weather = JSON.parse(sandbox.__RNW_WIDGET_POLICY('weather'));
  const def = JSON.parse(sandbox.__RNW_WIDGET_POLICY('default'));
  conform('abi/policy.json', {
    fn: '__RNW_WIDGET_POLICY',
    direction: 'outbound (native calls JS) — but NO native caller exists yet',
    argOrder: ['widgetName'],
    cases: [
      { args: ['weather'], return: weather },
      { args: ['default'], return: def },
    ],
  });
}

// 8. colors.json — color resolution truth table. Color is resolved in JS
//    (packages/reconciler/resolveStyle.ts), so this re-runs resolveColor(input)
//    for every entry and deep-equals against the committed `expected` (null
//    when dropped). There are no per-platform columns: both natives read the
//    one canonical form.
{
  const relPath = 'colors.json';
  try {
    const doc = readFixture(relPath);
    const meta = doc._meta;
    const entries = doc.entries;
    let ok =
      meta &&
      typeof meta === 'object' &&
      meta._runtimeGenerated === true &&
      Array.isArray(entries) &&
      entries.length > 0;
    if (ok) {
      for (const e of entries) {
        const live = resolveColor(e.input) ?? null;
        if (!deepEqual(live, e.expected)) {
          ok = false;
          console.log(
            `FAIL  ${relPath}  (${e.id}: resolveColor(${JSON.stringify(e.input)}) -> ` +
              `${JSON.stringify(live)} != expected ${JSON.stringify(e.expected)})`
          );
          break;
        }
      }
    }
    if (ok) {
      pass++;
      console.log(`PASS  ${relPath}  (${entries.length} inputs re-run through resolveColor)`);
    } else {
      fail++;
      console.log(`FAIL  ${relPath}  (malformed, not runtime-generated, or resolver drift)`);
    }
  } catch (e) {
    fail++;
    console.log(`FAIL  ${relPath}  (could not read/parse: ${e.message})`);
  }
}

console.log(`\n${pass} passed, ${fail} failed (${pass + fail} fixtures checked)`);
if (fail > 0) {
  console.error('\nConformance FAILED: live code no longer reproduces the golden fixtures.');
  console.error('By the conformance contract the FIXTURE/GENERATOR is wrong, never src/.');
  console.error('Regenerate with `pnpm fixtures` after confirming the source change is intended.');
  process.exit(1);
} else {
  console.log('\nAll conformance fixtures reproduced by current code ✅');
  process.exit(0);
}
