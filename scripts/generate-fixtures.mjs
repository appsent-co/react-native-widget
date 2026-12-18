// Golden fixture generator. Every fixture is produced by executing the real
// code via two paths:
//   (1) The esbuild widget bundle, evaluated in a bare `vm` context that mimics
//       Hermes (same globals, the yoga-layout engine wired as __RNW_YOGA_LAYOUT,
//       a fixed mocked __RNW_FETCH). Drives the native ABI: __RNW_WIDGET_RENDER /
//       __RNW_ACTIONS.invoke / __RNW_LOAD / __RNW_WIDGET_POLICY / globalThis.fetch.
//   (2) The TS modules imported directly (this file runs under `tsx`) for the
//       pure helpers: styleToYoga, measureText, defineAction/invokeAction,
//       defineLoader/runLoader, and the raw yoga-layout engine for layout cases.
//
// Determinism: no Date, no Math.random, no network; __RNW_FETCH is a fixed mock.
// Object keys in every captured value are preserved in insertion order so the
// pretty-printed JSON is byte-stable across runs.
//
// Run: pnpm fixtures   (or: node_modules/.bin/tsx scripts/generate-fixtures.mjs)

import { build } from 'esbuild';
import vm from 'node:vm';
import { mkdirSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, relative } from 'node:path';

import { bundleOptions, patchHermesInterop } from './build-widget-bundle.mjs';
import { buildTimerTree } from './timerFixture.mjs';
import { buildImageTree } from './imageFixture.mjs';
import { createYogaLayoutFn } from '../test/yogaExecutorNode.mjs';

// Real TS modules (this file is executed by tsx, so .ts imports resolve).
import { styleToYoga } from '../packages/react-native-widget/src/layout/style.ts';
import { measureText } from '../packages/react-native-widget/src/layout/measureText.ts';
import { defineAction, invokeAction } from '../packages/react-native-widget/src/authoring/registry/actions.ts';
import { defineLoader, runLoader } from '../packages/react-native-widget/src/authoring/registry/loader.ts';
import { resolveColor, resolveStyle } from '../packages/react-native-widget/src/reconciler/resolveStyle.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIX = resolve(root, 'protocol/fixtures');

/** Pretty JSON, trailing newline, deterministic (no key reordering). */
function writeFixture(relPath, obj) {
  const abs = resolve(FIX, relPath);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, JSON.stringify(obj, null, 2) + '\n');
}

// ---------------------------------------------------------------------------
// 1. Build + evaluate the bundle in a Hermes-like vm sandbox.
// ---------------------------------------------------------------------------
const result = await build(bundleOptions({ write: false }));
const code = patchHermesInterop(result.outputFiles[0].text);

// Fixed mock fetch payload (the wttr.in j1 shape the example loader parses).
// Deterministic — no network. We also record what the polyfill sends.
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

// ---------------------------------------------------------------------------
// 2. nodes/*.json — real __RNW_WIDGET_RENDER output (incl. attached Yoga frames)
// ---------------------------------------------------------------------------
{
  const propsJson = '{}';
  const optsJson = JSON.stringify({ width: 300, height: 200 });
  const storageJson = '{}';
  const tree = JSON.parse(
    sandbox.__RNW_WIDGET_RENDER(propsJson, optsJson, storageJson)
  );
  writeFixture('nodes/sample.json', {
    _meta: {
      producer: `globalThis.__RNW_WIDGET_RENDER(${JSON.stringify(propsJson)}, ${JSON.stringify(optsJson)}, ${JSON.stringify(storageJson)})`,
      description:
        "SampleWidget (the 'default' widget) at a 300x200 dp cell, default greeting, empty storage (count falls back to 0). Captures the nested View>Text/View(row)>Text+Text/Button>Text tree, the Button's action descriptor, style passthrough, and Yoga `layout` frames on every element node.",
    },
    args: { propsJson, optsJson, storageJson },
    tree,
  });
}
{
  // SampleWidget with NO cell size -> pre-layout wire shape (no `layout` fields).
  const propsJson = '{}';
  const optsJson = '{}';
  const storageJson = '{}';
  const tree = JSON.parse(
    sandbox.__RNW_WIDGET_RENDER(propsJson, optsJson, storageJson)
  );
  writeFixture('nodes/sample-no-layout.json', {
    _meta: {
      producer: `globalThis.__RNW_WIDGET_RENDER(${JSON.stringify(propsJson)}, ${JSON.stringify(optsJson)}, ${JSON.stringify(storageJson)})`,
      description:
        'Same SampleWidget but opts omit width/height -> computeLayout is skipped, so every node lacks the `layout` field. Proves layout is an additive post-pass, not part of serialization.',
    },
    args: { propsJson, optsJson, storageJson },
    tree,
  });
}
{
  // WeatherWidget WITH fixed data (the data-driven branch).
  const propsJson = '{}';
  const optsJson = JSON.stringify({ width: 300, height: 200, widget: 'weather' });
  const storageJson = '{}';
  const dataJson = JSON.stringify({ city: 'Paris', tempF: 68, summary: 'Sunny' });
  const tree = JSON.parse(
    sandbox.__RNW_WIDGET_RENDER(propsJson, optsJson, storageJson, dataJson)
  );
  writeFixture('nodes/weather.json', {
    _meta: {
      producer: `globalThis.__RNW_WIDGET_RENDER(${JSON.stringify(propsJson)}, ${JSON.stringify(optsJson)}, ${JSON.stringify(storageJson)}, ${JSON.stringify(dataJson)})`,
      description:
        "WeatherWidget (registered as 'weather') at 300x200 dp WITH fixed loaded data {city:'Paris',tempF:68,summary:'Sunny'} injected as the `data` prop. Temperature text = '68°'. Captures styles + Yoga frames.",
    },
    args: { propsJson, optsJson, storageJson, dataJson },
    tree,
  });
}
{
  // WeatherWidget placeholder (no data -> 'Loading weather…').
  const propsJson = '{}';
  const optsJson = JSON.stringify({ width: 300, height: 200, widget: 'weather' });
  const storageJson = '{}';
  const tree = JSON.parse(
    sandbox.__RNW_WIDGET_RENDER(propsJson, optsJson, storageJson)
  );
  writeFixture('nodes/weather-placeholder.json', {
    _meta: {
      producer: `globalThis.__RNW_WIDGET_RENDER(${JSON.stringify(propsJson)}, ${JSON.stringify(optsJson)}, ${JSON.stringify(storageJson)})`,
      description:
        "WeatherWidget with NO data (4th arg omitted) -> first-display placeholder: View>Text('Loading weather…'), plus Yoga frames at 300x200.",
    },
    args: { propsJson, optsJson, storageJson },
    tree,
  });
}
{
  // Error card: unregistered widget name -> errorTree (no `layout`).
  const propsJson = '{}';
  const optsJson = JSON.stringify({ width: 300, height: 200, widget: 'does-not-exist' });
  const storageJson = '{}';
  const tree = JSON.parse(
    sandbox.__RNW_WIDGET_RENDER(propsJson, optsJson, storageJson)
  );
  writeFixture('nodes/error-unknown-widget.json', {
    _meta: {
      producer: `globalThis.__RNW_WIDGET_RENDER(${JSON.stringify(propsJson)}, ${JSON.stringify(optsJson)}, ${JSON.stringify(storageJson)})`,
      description:
        'Requesting an unregistered widget name yields the fixed errorTree array (tags 1/2/3, View {padding:12,backgroundColor:#7F1D1D} > Text {color:#FECACA,fontSize:12} > text). Built WITHOUT a layout pass -> NO `layout` fields even though a cell size was provided. Still a bare array.',
    },
    args: { propsJson, optsJson, storageJson },
    tree,
  });
}
// Timer nodes: self-ticking clock leaves. Produced by the reconciler and the
// same yoga engine the bundle uses (installed on globalThis as __RNW_YOGA_LAYOUT
// for computeLayout). Records the wire shape both natives map to a self-updating
// view — iOS Text(timerInterval:)/.timer, Android Chronometer — with no reload,
// timeline entry, or refresh budget.
{
  const tree = buildTimerTree();
  writeFixture('nodes/timer.json', {
    _meta: {
      producer:
        'renderWidgetOnce(<View><Timer to=…/><Timer from=…/></View>); computeLayout(tree, 300, 200)  // packages/reconciler + packages/layout, same yoga engine as the bundle',
      description:
        "A View containing two self-ticking Timer leaves at a 300x200 dp cell: a COUNTDOWN (type:'Timer', props.to=1750000060000 epoch ms) and a COUNT-UP (props.from=1750000000000). Timer is a PURE data node — no callbacks, only {to?|from?, style?}. Both natives map it to a view that updates itself every second with NO Hermes reload / new timeline entry / refresh budget: iOS Text(timerInterval:countsDown:)/Text(_,style:.timer), Android Chronometer (+setChronometerCountDown for `to`). A Timer is laid out as a measured text-leaf (placeholder '00:00:00'), so it carries a `layout` frame like Text.",
    },
    cell: { width: 300, height: 200 },
    tree,
  });
}
// Image node: a static image leaf. Produced by the reconciler and the same yoga
// engine the bundle uses (installed on globalThis as __RNW_YOGA_LAYOUT for
// computeLayout). The source is an INLINE data-URI object (the canonical 16x16
// PNG) so the fixture is self-contained and never depends on the esbuild
// image-asset import. Records the wire shape both natives paint into the
// Yoga-computed frame: iOS SwiftUI Image, Android ImageView in the RemoteViews.
{
  const tree = buildImageTree();
  writeFixture('nodes/image.json', {
    _meta: {
      producer:
        "renderWidgetOnce(<View><Image source={{uri:'data:…',width:16,height:16,scale:1}} resizeMode='cover' style={{width:48,height:48}}/></View>); computeLayout(tree, 300, 200)  // packages/reconciler + packages/layout, same yoga engine as the bundle",
      description:
        "A View containing one static Image leaf at a 300x200 dp cell. type:'Image' is a PURE data node — no callbacks, only {source, resizeMode?, style?}. `source` is the LOCKED object shape {uri (data:image/png;base64 of the canonical 16x16 PNG), width:16, height:16, scale:1}; resizeMode:'cover' (the RN default). The Image is a MEASURED LEAF: its basis would be the source display size (width/scale x height/scale = 16x16 dp), but the explicit style {width:48,height:48} OVERRIDES it, so the `layout` frame is 48x48. Both natives paint the decoded bytes into that frame as the view's EXPLICIT size (not wrap_content): iOS SwiftUI Image, Android ImageView in the RemoteViews. source/resizeMode pass through serialization untouched (not color keys, not functions).",
    },
    cell: { width: 300, height: 200 },
    tree,
  });
}

// ---------------------------------------------------------------------------
// 3. yoga/*.json — YogaLayoutInput cases -> real Frame[] from yoga-layout.
//    Run against the SAME engine the bundle uses (createYogaLayoutFn).
// ---------------------------------------------------------------------------
const yogaEngine = createYogaLayoutFn();
const yogaCases = [
  {
    file: 'row-two-children',
    description:
      'Row root cell 200x100 with a fixed 50x40 box + a flex:1 box. Exercises FlexDirection.Row=2 and flex shorthand expansion (grow1/shrink1/basis0).',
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
    description:
      'Column root cell 200x100 with two stacked equal flex:1 children. FlexDirection.Column=0 default-axis stacking.',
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
    description:
      'Column root 200x100 with padding:{all:10} and one flex:1 child. Verifies Yoga bakes parent padding into the child border-box origin.',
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
    description:
      'Column root 200x100 -> a flex:1 Row container -> two fixed 40x40 children, justifyContent:center(1), alignItems:center(2). Nesting depth >1 + enum mapping + relative child frames.',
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
    description:
      "Column root 200x100 containing one Text leaf whose basis size came from measureText('Hello',14)={width:39,height:19}. The measured estimate becomes width/height in the IR.",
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
    description:
      "Column root 200x100 with one child width:'50%', height:30, margin:{all:8}. Length percent passthrough (setWidthPercent) + margin edges.",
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
  writeFixture(`yoga/${c.file}.json`, {
    _meta: {
      producer: 'createYogaLayoutFn()(input)  // yoga-layout npm, mirrors __RNW_YOGA_LAYOUT',
      description: c.description,
    },
    input: c.input,
    frames,
  });
}

// ---------------------------------------------------------------------------
// 4. text-measure.json — real measureText() inputs -> outputs.
// ---------------------------------------------------------------------------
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
  writeFixture('text-measure.json', {
    _meta: {
      producer: "measureText(text, fontSize?)  // packages/layout/measureText.ts",
      description:
        'measureText estimates: width=ceil(longestLineChars*fontSize*0.55), height=ceil(lines*fontSize*1.3), DEFAULT_FONT_SIZE=14, honoring explicit \\n only.',
    },
    cases: results,
  });
}

// ---------------------------------------------------------------------------
// 5. styles/*.json — real styleToYoga() inputs -> YogaStyleIR.
// ---------------------------------------------------------------------------
const styleCases = [
  {
    file: 'flex-shorthand',
    description: "flex:1 shorthand expands to {flexGrow:1, flexShrink:1, flexBasis:0}.",
    input: { flex: 1 },
  },
  {
    file: 'flex-longhand-overrides',
    description: 'Explicit flexGrow/flexShrink/flexBasis longhands win over the flex shorthand.',
    input: { flex: 1, flexGrow: 3, flexShrink: 0, flexBasis: 12 },
  },
  {
    file: 'row-justify-align',
    description:
      "flexDirection:'row' (2), justifyContent:'space-between' (3), alignItems:'center' (2) -> numeric enums.",
    input: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  },
  {
    file: 'padding-shorthand-family',
    description:
      'padding + paddingHorizontal + paddingTop expand into an Edges object (all/horizontal/top).',
    input: { padding: 16, paddingHorizontal: 8, paddingTop: 4 },
  },
  {
    file: 'lengths-percent-auto',
    description:
      "width:'50%' (percent passthrough), height:30 (point), maxWidth:'auto', minHeight:10.",
    input: { width: '50%', height: 30, maxWidth: 'auto', minHeight: 10 },
  },
  {
    file: 'position-absolute-insets',
    description:
      "position:'absolute' (positionType 2) with top/left/right insets read as position Edges.",
    input: { position: 'absolute', top: 4, left: 8, right: 2 },
  },
  {
    file: 'gap-family',
    description: 'gap + rowGap + columnGap -> gap:{all,row,column}.',
    input: { gap: 10, rowGap: 4, columnGap: 6 },
  },
  {
    file: 'visual-keys-dropped',
    description:
      'Color/visual + unknown keys (backgroundColor/color/fontSize/borderRadius/foo) are NOT layout-relevant and never reach the IR (empty {}). Proves the JS layer is color-blind.',
    input: { backgroundColor: '#0F172A', color: '#FFFFFF', fontSize: 18, borderRadius: 8, foo: 'bar' },
  },
];
for (const c of styleCases) {
  writeFixture(`styles/${c.file}.json`, {
    _meta: {
      producer: 'styleToYoga(input)  // packages/layout/style.ts',
      description: c.description,
    },
    input: c.input,
    ir: styleToYoga(c.input),
  });
}

// borderRadius wire contract: unlike styleToYoga (which drops every visual key,
// see visual-keys-dropped.json), the serialized tree carries visual styles
// verbatim — resolveStyle resolves color keys to canonical rgba and passes the
// non-color `borderRadius` through untouched. This is the exact value both
// natives read: iOS WidgetTreeView.swift cornerRadius and Android
// WidgetRenderer.kt setViewOutlinePreferredRadius (Style.borderRadius()).
{
  const input = { backgroundColor: '#1D4ED8', borderRadius: 12, foo: 'bar' };
  writeFixture('styles/border-radius-passthrough.json', {
    _meta: {
      producer: 'resolveStyle(input)  // packages/reconciler/resolveStyle.ts',
      description:
        'Serialized-tree style passthrough: resolveStyle resolves backgroundColor to canonical rgba and keeps borderRadius (a non-color visual key) verbatim. borderRadius now has native parity — iOS cornerRadius (WidgetTreeView.swift) and Android setViewOutlinePreferredRadius (WidgetRenderer.kt via Style.borderRadius()).',
    },
    input,
    resolved: resolveStyle(input),
  });
}

// ---------------------------------------------------------------------------
// 6. envelopes/*.json — real invokeAction / __RNW_LOAD / fetch round-trips.
// ---------------------------------------------------------------------------
// invoke: increment over storage (via the bundle's __RNW_ACTIONS.invoke).
{
  const name = 'increment';
  const paramsJson = '{"amount":5}';
  const storageJson = '{"count":9}';
  const envelope = JSON.parse(sandbox.__RNW_ACTIONS.invoke(name, paramsJson, storageJson));
  writeFixture('envelopes/invoke-increment.json', {
    _meta: {
      producer: `globalThis.__RNW_ACTIONS.invoke(${JSON.stringify(name)}, ${JSON.stringify(paramsJson)}, ${JSON.stringify(storageJson)})`,
      description:
        "Action happy path: example 'increment' handler does current(9)+by(5)=14, writes storage -> dirty -> {ok:true, result:{count:14}, state:{count:14}}.",
    },
    args: { name, paramsJson, storageJson },
    envelope,
  });
}
// invoke: unknown action -> {ok:false, error}.
{
  const name = 'does-not-exist';
  const paramsJson = '{}';
  const storageJson = '{}';
  const envelope = JSON.parse(sandbox.__RNW_ACTIONS.invoke(name, paramsJson, storageJson));
  writeFixture('envelopes/invoke-unknown.json', {
    _meta: {
      producer: `globalThis.__RNW_ACTIONS.invoke(${JSON.stringify(name)}, ${JSON.stringify(paramsJson)}, ${JSON.stringify(storageJson)})`,
      description: 'Action failure path: unknown action name -> {ok:false, error} with no result/state.',
    },
    args: { name, paramsJson, storageJson },
    envelope,
  });
}
// invoke: a read-only action that does NOT write storage -> `state` OMITTED.
// Driven against the REAL TS actions module (defineAction + invokeAction).
{
  defineAction('readonly', (p) => ({ echo: p }));
  const name = 'readonly';
  const paramsJson = '{"x":1}';
  const envelope = JSON.parse(invokeAction(name, paramsJson));
  writeFixture('envelopes/invoke-no-write.json', {
    _meta: {
      producer:
        "defineAction('readonly', (p) => ({ echo: p })); invokeAction('readonly', '{\"x\":1}')  // packages/authoring/registry/actions.ts",
      description:
        'Action that returns a value but does NOT call setWidgetStorage -> dumpStorageIfDirty()===null -> `state` key OMITTED. {ok:true, result} only. Demonstrates `state` is conditional.',
    },
    args: { name, paramsJson },
    envelope,
  });
}
// load: weather with the FIXED mocked fetch -> {ok:true, data}.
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
  const fetchCall = fetchCalls[before]; // the call this load triggered
  writeFixture('envelopes/load-weather.json', {
    _meta: {
      producer: `await globalThis.__RNW_LOAD(${JSON.stringify(widgetName)}, ${JSON.stringify(ctxJson)})  // with a FIXED mocked __RNW_FETCH`,
      description:
        "Loader happy path: reads city 'Paris' from storage, awaits the mocked fetch (canned wttr.in j1 body), parses -> {ok:true, data:{city,tempF:68,summary:'Sunny'}}. Also records the URL + optsJson the fetch polyfill SENT to __RNW_FETCH.",
    },
    args: { widgetName, ctxJson },
    mockedFetchEnvelope: { ok: true, status: 200, headers: {}, body: FETCH_BODY },
    sentToNativeFetch: fetchCall ? { url: fetchCall.url, optsJson: fetchCall.optsJson } : null,
    envelope,
  });
}
// load: default widget (no loader) -> {ok:true, data:null}.
{
  const widgetName = 'default';
  const ctxJson = '{}';
  const envelope = JSON.parse(await sandbox.__RNW_LOAD(widgetName, ctxJson));
  writeFixture('envelopes/load-no-loader.json', {
    _meta: {
      producer: `await globalThis.__RNW_LOAD(${JSON.stringify(widgetName)}, ${JSON.stringify(ctxJson)})`,
      description:
        "No-op load: the default widget declares no loader -> {ok:true, data:null} (NOT an error).",
    },
    args: { widgetName, ctxJson },
    envelope,
  });
}
// load: unknown widget name -> {ok:true, data:null} (no loader binding).
{
  const widgetName = 'nope-not-a-widget';
  const ctxJson = '{}';
  const envelope = JSON.parse(await sandbox.__RNW_LOAD(widgetName, ctxJson));
  writeFixture('envelopes/load-unknown-widget.json', {
    _meta: {
      producer: `await globalThis.__RNW_LOAD(${JSON.stringify(widgetName)}, ${JSON.stringify(ctxJson)})`,
      description:
        "Unknown widget name has no loader binding -> treated as no-loader -> {ok:true, data:null} (NOT a hard error). Subtle branch in headless.ts __RNW_LOAD.",
    },
    args: { widgetName, ctxJson },
    envelope,
  });
}
// load: UNREGISTERED loader name via the REAL TS runLoader -> {ok:false, error}.
// (Reachable only via runLoader directly; __RNW_LOAD maps unknown widgets to the
// no-op case instead. We register one loader first so the "Registered:" list is
// deterministic.)
{
  defineLoader('weather', async () => ({}));
  const name = 'ghost';
  const envelope = JSON.parse(await runLoader(name));
  writeFixture('envelopes/load-unknown-loader.json', {
    _meta: {
      producer:
        "defineLoader('weather', ...); await runLoader('ghost')  // packages/authoring/registry/loader.ts (direct; NOT reachable via __RNW_LOAD)",
      description:
        'Loader HARD error: runLoader called with an unregistered LOADER name -> {ok:false, error:\"no loader \\\"ghost\\\". Registered: weather.\"}. This branch is unreachable from __RNW_LOAD (which maps unknown widgets to ok/null) — only direct runLoader callers hit it.',
    },
    args: { name, ctxJson: undefined },
    envelope,
  });
}
// fetch: the optsJson the polyfill SENDS + a success envelope round-trip
// (res.ok/res.status/res.json()) and a failure (ok:false) -> rejected fetch.
{
  // Success: drive the REAL globalThis.fetch the bundle installed over __RNW_FETCH.
  const before = fetchCalls.length;
  const res = await sandbox.fetch('https://example.test/api', {
    method: 'POST',
    headers: { a: 'b' },
    body: 'p',
  });
  const sent = fetchCalls[before];
  const body = await res.json();
  writeFixture('envelopes/fetch-success.json', {
    _meta: {
      producer:
        "globalThis.fetch('https://example.test/api', { method:'POST', headers:{a:'b'}, body:'p' })  // packages/runtime/fetch.ts over a mocked __RNW_FETCH",
      description:
        'fetch success round-trip: the optsJson the JS polyfill SENDS to __RNW_FETCH ({method,headers,body}), and the derived Response (ok/status/headers) + res.json() of the canned body.',
    },
    sentToNativeFetch: { url: sent.url, optsJson: sent.optsJson },
    mockedFetchEnvelope: { ok: true, status: 200, headers: {}, body: FETCH_BODY },
    response: { ok: res.ok, status: res.status, statusText: res.statusText, headers: res.headers },
    jsonBody: body,
  });
}
{
  // Failure: a separate sandbox whose __RNW_FETCH returns {ok:false,error}, so
  // we can prove the polyfill turns ok:false/error into a rejected fetch.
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
  writeFixture('envelopes/fetch-error.json', {
    _meta: {
      producer:
        "globalThis.fetch(...) where __RNW_FETCH resolves {ok:false, error:'boom'}  // packages/runtime/fetch.ts",
      description:
        'fetch failure: an envelope with ok:false (or a string `error`) is surfaced as a REJECTED fetch (thrown Error). Captures the thrown message.',
    },
    mockedFetchEnvelope: { ok: false, error: 'boom' },
    rejected: true,
    error: rejectedWith,
  });
}

// ---------------------------------------------------------------------------
// 7. abi/*.json — the call+return shapes from the ABI spec (round-trips).
// ---------------------------------------------------------------------------
// __RNW_WIDGET_RENDER (3-arg) with a non-default greeting + storage count.
{
  const args = ['{"greeting":"On-device 👋"}', JSON.stringify({ width: 300, height: 200 }), '{"count":9}'];
  const ret = JSON.parse(sandbox.__RNW_WIDGET_RENDER(...args));
  writeFixture('abi/render-default-basic.json', {
    _meta: {
      producer: `globalThis.__RNW_WIDGET_RENDER(${args.map((a) => JSON.stringify(a)).join(', ')})`,
      description:
        '__RNW_WIDGET_RENDER 3-arg round-trip: [propsJson, optsJson, storageJson] -> a BARE SerializedNode[] array (NOT an envelope) with Yoga frames. greeting threads through; count read from storage (9).',
    },
    fn: '__RNW_WIDGET_RENDER',
    direction: 'outbound (native calls JS)',
    argOrder: ['propsJson', 'optsJson', 'storageJson', 'dataJson?'],
    args,
    returnIsBareArray: Array.isArray(ret),
    return: ret,
  });
}
// __RNW_WIDGET_RENDER (4-arg) load+render with injected data.
{
  const args = [
    '{}',
    JSON.stringify({ width: 300, height: 200, widget: 'weather' }),
    '{}',
    JSON.stringify({ city: 'Paris', tempF: 68, summary: 'Sunny' }),
  ];
  const ret = JSON.parse(sandbox.__RNW_WIDGET_RENDER(...args));
  writeFixture('abi/render-with-data-4arg.json', {
    _meta: {
      producer: `globalThis.__RNW_WIDGET_RENDER(${args.map((a) => JSON.stringify(a)).join(', ')})`,
      description:
        '__RNW_WIDGET_RENDER 4-arg (load+render) path: dataJson injected as the `data` prop. Bare array return with Yoga frames.',
    },
    fn: '__RNW_WIDGET_RENDER',
    direction: 'outbound (native calls JS)',
    argOrder: ['propsJson', 'optsJson', 'storageJson', 'dataJson'],
    args,
    returnIsBareArray: Array.isArray(ret),
    return: ret,
  });
}
// __RNW_ACTIONS.invoke ABI (envelope, with state write-back).
{
  const args = ['increment', '{"amount":7}', '{"count":0}'];
  const ret = JSON.parse(sandbox.__RNW_ACTIONS.invoke(...args));
  writeFixture('abi/invoke-with-state.json', {
    _meta: {
      producer: `globalThis.__RNW_ACTIONS.invoke(${args.map((a) => JSON.stringify(a)).join(', ')})`,
      description:
        '__RNW_ACTIONS.invoke ABI: 0+7=7, handler writes storage -> {ok, result, state}. __RNW_ACTIONS is an OBJECT with an .invoke method; return is an ENVELOPE (not a bare array).',
    },
    fn: '__RNW_ACTIONS.invoke',
    direction: 'outbound (native calls JS)',
    argOrder: ['name', 'paramsJson', 'storageJson'],
    args,
    returnIsEnvelope: !Array.isArray(ret) && typeof ret === 'object',
    return: ret,
  });
}
// __RNW_LOAD ABI (Promise<envelope>, with fixed fetch).
{
  const args = ['weather', JSON.stringify({ storage: { city: 'Paris' }, width: 300, height: 200, widget: 'weather' })];
  const ret = JSON.parse(await sandbox.__RNW_LOAD(...args));
  writeFixture('abi/load-weather.json', {
    _meta: {
      producer: `await globalThis.__RNW_LOAD(${args.map((a) => JSON.stringify(a)).join(', ')})  // with a FIXED mocked __RNW_FETCH`,
      description:
        '__RNW_LOAD ABI: async, Promise<string> resolving a LoadResult ENVELOPE {ok, data}. ctxJson as native builds it (storage/width/height/widget; NO props — see divergence). Never rejects.',
    },
    fn: '__RNW_LOAD',
    direction: 'outbound (native calls JS), async',
    argOrder: ['widgetName', 'ctxJson'],
    args,
    returnIsEnvelope: !Array.isArray(ret) && typeof ret === 'object',
    return: ret,
  });
}
// __RNW_WIDGET_POLICY ABI (NO native caller today — JS surface only).
{
  const weather = JSON.parse(sandbox.__RNW_WIDGET_POLICY('weather'));
  const def = JSON.parse(sandbox.__RNW_WIDGET_POLICY('default'));
  writeFixture('abi/policy.json', {
    _meta: {
      producer: "globalThis.__RNW_WIDGET_POLICY('weather') / ('default')",
      description:
        "__RNW_WIDGET_POLICY ABI: returns a RefreshPolicy JSON. weather=periodic 30m (1800000ms), default=never. NOTE: this entry has ZERO native callers today (grep across android/ ios/ finds none) — the scheduler that would consume it is unbuilt. Fixture documents the JS surface only.",
    },
    fn: '__RNW_WIDGET_POLICY',
    direction: 'outbound (native calls JS) — but NO native caller exists yet',
    argOrder: ['widgetName'],
    cases: [
      { args: ['weather'], return: weather },
      { args: ['default'], return: def },
    ],
  });
}


// ---------------------------------------------------------------------------
// 8. colors.json — color resolution truth table.
//    Color is resolved in JS (packages/reconciler/resolveStyle.ts). Every input
//    is run through resolveColor() and its canonical `rgba(r,g,b,a)` output
//    recorded. Both natives (Style.kt / Style.swift) read only this canonical
//    form, identically — so there is no second parser to diverge and no
//    per-platform columns.
// ---------------------------------------------------------------------------
{
  // Each entry: a single canonical `expected` (or null when the input is
  // invalid and the color is dropped, the silent-fail both platforms share).
  const inputs = [
    {
      id: 'hex6_red',
      input: '#FF0000',
      note: 'Opaque red. #RRGGBB.',
    },
    {
      id: 'hex6_lowercase',
      input: '#00ff00',
      note: 'Lowercase hex, opaque green. Case-insensitive.',
    },
    {
      id: 'hex3_short',
      input: '#F00',
      note: 'WAS iOS-only (item 2): #RGB short-hex expands -> #FF0000. Now resolved in JS, so BOTH platforms get it.',
    },
    {
      id: 'hex8_alpha',
      input: '#FF000080',
      note: 'WAS the CRITICAL alpha-order divergence (item 1): 8-digit hex is #RRGGBBAA (alpha LAST, RN convention) -> red @ 50%. One JS rule now; both platforms agree.',
    },
    {
      id: 'hex8_argb_form',
      input: '#80FF0000',
      note: 'Read as #RRGGBBAA (alpha last): R=0x80,G=0xFF,B=0,A=0 -> fully transparent. The RN convention, applied uniformly.',
    },
    {
      id: 'named_white',
      input: 'white',
      note: 'Named color -> sRGB rgba(255,255,255,1) on both.',
    },
    {
      id: 'named_red',
      input: 'red',
      note: 'WAS the semantic divergence (item 6): iOS used SwiftUI adaptive .red (~255,59,48), Android pure sRGB. JS now resolves named colors to sRGB for both.',
    },
    {
      id: 'named_grey_spelling',
      input: 'grey',
      note: 'WAS divergent (item 4): British spelling -> sRGB gray on both now.',
    },
    {
      id: 'named_transparent',
      input: 'transparent',
      note: 'WAS divergent (item 5): Android had no transparent. JS maps transparent/clear -> rgba(0,0,0,0) for both.',
    },
    {
      id: 'named_clear',
      input: 'clear',
      note: 'transparent/clear both -> rgba(0,0,0,0).',
    },
    {
      id: 'named_yellow',
      input: 'yellow',
      note: 'WAS Android-only (item 3): iOS named table lacked yellow/cyan/magenta/etc. JS union resolves them for both.',
    },
    {
      id: 'named_cyan',
      input: 'cyan',
      note: 'Android extra, now resolved for both -> rgba(0,255,255,1).',
    },
    {
      id: 'named_magenta',
      input: 'magenta',
      note: 'Android extra, now resolved for both -> rgba(255,0,255,1).',
    },
    {
      id: 'named_orange',
      input: 'orange',
      note: 'Common CSS color now in the union table.',
    },
    {
      id: 'named_unknown',
      input: 'rebeccapurple',
      note: 'Not in the table -> dropped (null) on both. Agree.',
    },
    {
      id: 'rgb_passthrough',
      input: 'rgb(10, 20, 30)',
      note: 'rgb() functional input -> normalised to rgba with alpha 1.',
    },
    {
      id: 'rgba_passthrough',
      input: 'rgba(255, 0, 0, 0.5)',
      note: 'rgba() functional input -> alpha preserved/rounded.',
    },
    {
      id: 'whitespace_hex',
      input: ' #FF0000 ',
      note: 'WAS divergent: surrounding whitespace trimmed in JS -> ok for both.',
    },
    {
      id: 'empty_string',
      input: '',
      note: 'Empty string -> dropped (null). Agree.',
    },
    {
      id: 'non_color_value',
      input: 'FF0000',
      note: 'Hex WITHOUT leading # -> dropped (null). Both require # for hex. Agree.',
    },
  ];

  const entries = inputs.map((e) => ({
    id: e.id,
    input: e.input,
    expected: resolveColor(e.input) ?? null,
    note: e.note,
  }));

  writeFixture('colors.json', {
    _meta: {
      producer:
        'resolveColor(input)  // packages/reconciler/resolveStyle.ts — color is resolved in JS. Both natives (Style.kt / Style.swift) read ONLY the canonical rgba(r,g,b,a) form, identically.',
      _runtimeGenerated: true,
      canonicalForm: 'rgba(r,g,b,a)  // r,g,b ints 0-255; a float 0-1',
      consumers: [
        'android/src/main/java/com/appsent/widget/Style.kt (Style.parseRgba)',
        'ios/Sources/RNWidget/Style.swift (Style.parseRgba)',
      ],
      note: 'expected=null means the input is invalid/unknown and the color key is DROPPED (silent fail) — identical on both platforms. There are NO per-platform columns and NO divergent rows: PROTOCOL.md §10 items 1-6 are RESOLVED because there is now exactly ONE resolver (JS) and the natives have no color parser.',
    },
    entries,
  });
}

// ---------------------------------------------------------------------------
// Print a manifest of everything written.
// ---------------------------------------------------------------------------
function walk(dir, acc = []) {
  for (const name of readdirSync(dir).sort()) {
    const p = resolve(dir, name);
    if (statSync(p).isDirectory()) walk(p, acc);
    else acc.push(p);
  }
  return acc;
}
const files = walk(FIX);
let total = 0;
for (const f of files) {
  const size = statSync(f).size;
  total += size;
  // eslint-disable-next-line no-console
  console.log(`${String(size).padStart(7)}  ${relative(root, f)}`);
}
// eslint-disable-next-line no-console
console.log(`\n${files.length} files, ${total} bytes total under protocol/fixtures/`);

process.exit(0);
