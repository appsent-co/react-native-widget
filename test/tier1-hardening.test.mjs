// End-to-end verification for Tier 1 hardening:
//   1. Native text measurement IR (`host.supportsTextMeasurement` + `textMeasure` +
//      Yoga `setMeasureFunc` wrapping, `numberOfLines`, `fontWeight`, `textAlign`,
//      `ellipsizeMode`, `lineHeight`, `fontScale`, explicit size overrides).
//   2. Dark Mode (`colorScheme` via `useColorScheme()`, `useWidgetContext()`,
//      `props.colorScheme`, and `LoaderContext.colorScheme`) + `fontScale`.
//   3. Async `defineAction` (sync returns string; async `await fetch()` returns
//      Promise<string> capturing post-await `setWidgetStorage`; rejections
//      resolve cleanly to `{ ok: false, error }`).
//   4. Render errors are scoped to the returned frame.
//   5. Native release/security invariants (Android Gradle / ProGuard / Manifest /
//      iOS heap caps & log redaction).
//
// Run: node test/tier1-hardening.test.mjs

import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWidgetBundle } from './widgetSandbox.mjs';

import { bundleOptions, patchHermesInterop } from '../scripts/build-widget-bundle.mjs';
import { createYogaLayoutFn } from './yogaExecutorNode.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

let passed = 0;
let failed = 0;

function check(label, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`PASS  ${label}`);
  } else {
    failed++;
    console.log(`FAIL  ${label}${detail ? ` (${detail})` : ''}`);
  }
}

// Build an in-memory widget bundle exercising every Tier 1 authoring feature:
// text styling, Dark Mode, fontScale, async actions, throwing widget, loader.
const entrySource = `
import {
  View,
  Text,
  Image,
  Timer,
  Button,
  defineAction,
  defineLoader,
  getWidgetStorage,
  setWidgetStorage,
  useColorScheme,
  useWidgetContext,
} from '@appsent-co/react-native-widget';
import { registerWidget } from '@appsent-co/react-native-widget/headless';

const syncBump = defineAction('syncBump', (params) => {
  const prev = getWidgetStorage('count', 0);
  const next = prev + (typeof params.by === 'number' ? params.by : 1);
  setWidgetStorage('count', next);
  return { count: next };
});

const asyncFetchAction = defineAction('asyncFetchAction', async (params) => {
  const res = await fetch('https://api.example.test/items/' + String(params.id || '1'));
  const json = await res.json();
  setWidgetStorage('fetchedTitle', json.title);
  return { okTitle: json.title };
});

const asyncFailingAction = defineAction('asyncFailingAction', async () => {
  await Promise.resolve();
  throw new Error('network boom');
});

const cycle = {};
cycle.self = cycle;
defineAction('cyclicResult', async () => cycle);
defineAction('cyclicState', async () => setWidgetStorage('bad', cycle));
defineAction('emptyError', () => { throw new Error(); });
defineLoader('cyclicLoader', () => cycle);
defineLoader('emptyErrorLoader', async () => { throw new Error(); });
defineLoader('readSnapshot', ({ props, storage }) => ({
  props, storage, city: getWidgetStorage('city', 'unset'),
}));

const themedLoader = defineLoader('themedLoader', async (ctx) => {
  const res = await fetch('https://api.example.test/theme?mode=' + (ctx.colorScheme || 'none'));
  const json = await res.json();
  return {
    schemeSeen: ctx.colorScheme,
    scaleSeen: ctx.fontScale,
    remote: json.title,
  };
});

function ThemedTextWidget({ colorScheme, data }) {
  const hookScheme = useColorScheme();
  const wctx = useWidgetContext();
  const isDark = hookScheme === 'dark';
  return (
    <View style={{ flex: 1, padding: 12, backgroundColor: isDark ? '#111827' : '#FFFFFF' }}>
      <Text
        numberOfLines={1}
        ellipsizeMode="tail"
        style={{
          fontSize: 16,
          fontWeight: '700',
          textAlign: 'center',
          color: isDark ? '#F9FAFB' : '#111827',
        }}
      >
        A very long headline that should wrap or truncate when constrained
      </Text>
      <Text
        style={{
          fontSize: 14,
          lineHeight: 20,
          color: isDark ? '#9CA3AF' : '#374151',
        }}
      >
        {\`prop=\${colorScheme ?? 'none'} hook=\${hookScheme} scale=\${wctx.fontScale} data=\${data ? data.schemeSeen : 'none'}\`}
      </Text>
      <Text style={{ fontSize: 14, width: 80, height: 24 }}>Fixed</Text>
      <Button action={asyncFetchAction({ id: '42' })} style={{ padding: 8 }}>
        <Text style={{ fontSize: 14, fontWeight: '600' }}>Sync</Text>
      </Button>
      <Button action={syncBump({ by: 2 })} style={{ padding: 8 }}>
        <Text style={{ fontSize: 14 }}>+2</Text>
      </Button>
    </View>
  );
}

function CrashingWidget() {
  throw new Error('intentional widget crash');
}

registerWidget(ThemedTextWidget, 'themed', {
  loader: themedLoader,
  refresh: { kind: 'periodic', everyMs: 900_000 },
});
registerWidget(CrashingWidget, 'crash');
registerWidget(() => { throw new Error(); }, 'emptyError');
registerWidget(ThemedTextWidget, 'cycle', { loader: 'cyclicLoader' });
registerWidget(ThemedTextWidget, 'emptyLoader', { loader: 'emptyErrorLoader' });
registerWidget(CrashingWidget, 'replace', { loader: themedLoader, refresh: { kind: 'after', inMs: 500 } });
registerWidget(ThemedTextWidget, 'replace');
registerWidget(ThemedTextWidget, 'snapshot', { loader: 'readSnapshot' });
registerWidget(() => (
  <View style={{ alignItems: 'flex-start' }}>
    <Timer to={10000} style={{ fontWeight: 700 }} />
    <Image source={{ uri: 'file://logo.png', width: 128, height: 64, scale: 2 }} style={{ width: 40 }} />
    <Text>after</Text>
    <View widgetURL="demo://tasks" accessibilityLabel="Today">
      <Text style={{ fontFamily: 'Nunito-Regular', fontSize: 13 }}>Next <Text style={{ color: '#00f' }}>🧽<Text style={{ fontSize: 18 }}>Sink</Text></Text>!</Text>
      <Button accessibilityLabel="Finish" />
      <Image accessibilityLabel="Room" source="file://room.png" />
    </View>
  </View>
), 'leaves');
`;

const built = await build(
  bundleOptions({
    entry: resolve(root, 'example/widget/index.tsx'),
    entryPoints: undefined,
    stdin: {
      contents: entrySource,
      resolveDir: root,
      loader: 'tsx',
      sourcefile: 'tier1-virtual-widget.tsx',
    },
    write: false,
  })
);
const code = patchHermesInterop(built.outputFiles[0].text);

// Deterministic wrapping text measurer mirroring CoreText / StaticLayout:
// each char is 0.6 * fontSize * fontScale wide; wraps when widthMode != 0.
const measureCalls = [];
function mockNativeTextMeasurer(tm, width, widthMode, height, heightMode) {
  measureCalls.push({ tm, width, widthMode, height, heightMode });
  const scale = tm.fontScale ?? 1;
  const charW = tm.fontSize * scale * 0.6;
  const lineH = Math.ceil((tm.lineHeight ? tm.lineHeight * scale : tm.fontSize * scale * 1.3));
  const rawW = Math.ceil(tm.text.length * charW);

  let lines = 1;
  let measuredW = rawW;
  if (widthMode !== 0 && Number.isFinite(width) && width > 0 && rawW > width) {
    lines = Math.ceil(rawW / width);
    measuredW = width;
  }
  if (tm.numberOfLines && tm.numberOfLines > 0 && lines > tm.numberOfLines) {
    lines = tm.numberOfLines;
  }
  let measuredH = lines * lineH;

  if (widthMode === 1 && Number.isFinite(width)) measuredW = width;
  else if (widthMode === 2 && Number.isFinite(width)) measuredW = Math.min(measuredW, width);

  if (heightMode === 1 && Number.isFinite(height)) measuredH = height;
  else if (heightMode === 2 && Number.isFinite(height)) measuredH = Math.min(measuredH, height);

  return { width: measuredW, height: measuredH };
}

const fetchCalls = [];
const { sandbox, runtime, logs } = runWidgetBundle(code, {
  supportsTextMeasurement: true,
  layout: createYogaLayoutFn({ textMeasurer: mockNativeTextMeasurer }),
  fetch: (url, optsJson) => {
    fetchCalls.push({ url, optsJson });
    return Promise.resolve(JSON.stringify({
      ok: true,
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Fetched Widget Item' }),
    }));
  },
}, 'tier1.bundle.js');

// The same object can appear twice in a log without forming a cycle.
{
  const shared = { count: 3 };
  const cycle = { shared };
  cycle.self = cycle;
  sandbox.console.log(shared, { a: shared, b: shared }, cycle);
  check('console preserves objects and marks only cycles',
    logs.at(-1)?.message === '{"count":3} {"a":{"count":3},"b":{"count":3}} {"shared":{"count":3},"self":"[Circular]"}');
  sandbox.reportError(cycle);
  check('reportError can log a cyclic error object', logs.at(-1)?.message.includes('[Circular]'));
}

// ── 1. Native Text Measurement + Styling + Dark Mode + fontScale ────────────
{
  measureCalls.length = 0;
  const optsDark = JSON.stringify({
    width: 160,
    height: 240,
    widget: 'themed',
    colorScheme: 'dark',
    fontScale: 1.5,
  });
  const dark = runtime.render('{}', optsDark, '{}');
  const tree = JSON.parse(dark.treeJson);
  const rootNode = tree[0];

  check('dark mode background resolved (#111827)', rootNode.props.style.backgroundColor === 'rgba(17,24,39,1)');
  check('native text measurer was invoked by Yoga', measureCalls.length >= 4, `calls=${measureCalls.length}`);

  const headline = rootNode.children[0];
  check('headline preserves numberOfLines=1', headline.props.numberOfLines === 1);
  check('headline preserves ellipsizeMode="tail"', headline.props.ellipsizeMode === 'tail');
  check('headline preserves fontWeight="700"', headline.props.style.fontWeight === '700');
  check('headline preserves textAlign="center"', headline.props.style.textAlign === 'center');
  // Root is 160 - 2*12 padding = 136dp wide; headline stretches to 136dp and is
  // capped to 1 line at fontSize=16 * fontScale=1.5 * 1.3 = ceil(31.2) = 32dp!
  check('headline stretched to inner width 136dp', Math.round(headline.layout.width) === 136, `w=${headline.layout.width}`);
  check('headline capped to 1 line height (32dp at fontScale=1.5)', Math.round(headline.layout.height) === 32, `h=${headline.layout.height}`);

  const body = rootNode.children[1];
  const bodyText = body.children[0].text;
  check(
    'colorScheme & fontScale threaded to props, useColorScheme(), and useWidgetContext()',
    bodyText === 'prop=dark hook=dark scale=1.5 data=none',
    bodyText
  );
  // Body has no numberOfLines, lineHeight=20 * 1.5 = 30dp per line, wraps to >=2 lines!
  check('multi-line body wrapped (>1 line height >= 60dp)', body.layout.height >= 60, `h=${body.layout.height}`);

  const fixed = rootNode.children[2];
  check('explicit style width/height overrides text measure (80x24)', fixed.layout.width === 80 && fixed.layout.height === 24);

  check('valid render returns no error', dark.error === null);
}

{
  measureCalls.length = 0;
  const options = JSON.stringify({ widget: 'leaves', width: 200, height: 150 });
  const tree = JSON.parse(runtime.render('{}', options).treeJson);
  const [timer, image, text, card] = tree[0].children;
  const [title, button, icon] = card.children;
  const runs = title.props.textRuns;
  check('root links and labels survive serialization', card.props.widgetURL === 'demo://tasks' &&
    card.props.accessibilityLabel === 'Today' && button.props.accessibilityLabel === 'Finish' &&
    icon.props.accessibilityLabel === 'Room');
  check('nested spans inherit and restore styles', runs.length === 4 &&
    runs[2].style.fontFamily === 'Nunito-Regular' && runs[2].style.fontSize === 18 &&
    runs[2].style.color === 'rgba(0,0,255,1)' && !runs[3].style.color && runs[3].style.fontSize === 13);
  check('native measurement receives the same styled text as rendering',
    measureCalls.some(({ tm }) => tm.text === 'Next 🧽Sink!' && tm.textRunsJSON === JSON.stringify(runs)));
  check('timer reserves clock text with normalized font weight',
    measureCalls.some(({ tm }) => tm.text === '00:00:00' && tm.fontWeight === '700'));
  check('explicit image width overrides its scaled width and keeps scaled height',
    image.layout.width === 40 && image.layout.height === 32);
  check('siblings keep their own frames after measured leaves',
    text.layout.top === timer.layout.height + image.layout.height);
}

// Light mode & default fontScale check
{
  const optsLight = JSON.stringify({
    width: 300,
    height: 200,
    widget: 'themed',
    colorScheme: 'light',
  });
  const tree = JSON.parse(runtime.render('{}', optsLight, '{}').treeJson);
  check('light mode background resolved (#FFFFFF)', tree[0].props.style.backgroundColor === 'rgba(255,255,255,1)');
  check(
    'light mode text confirms prop=light hook=light scale=1',
    tree[0].children[1].children[0].text === 'prop=light hook=light scale=1 data=none'
  );
}

// Omitted colorScheme does not inject props.colorScheme, hook defaults to 'light'
{
  const optsOmitted = JSON.stringify({ width: 300, height: 200, widget: 'themed' });
  const tree = JSON.parse(runtime.render('{}', optsOmitted, '{}').treeJson);
  check(
    'omitted colorScheme keeps prop=none and hook=light',
    tree[0].children[1].children[0].text === 'prop=none hook=light scale=1 data=none'
  );
}

{
  const props = JSON.stringify({ colorScheme: 'light', data: { schemeSeen: 'old' } });
  const options = JSON.stringify({ widget: 'themed', colorScheme: 'dark' });
  const data = JSON.stringify({ schemeSeen: 'fresh' });
  const tree = JSON.parse(runtime.render(props, options, '{}', data).treeJson);
  check(
    'explicit props override appearance defaults and loader data replaces props.data',
    tree[0].children[1].children[0].text === 'prop=light hook=dark scale=1 data=fresh'
  );
}

// ── 2. LoaderContext carries colorScheme & fontScale ────────────────────────
{
  const loadEnv = JSON.parse(
    await runtime.load(
      'themed',
      JSON.stringify({ storage: {}, width: 300, height: 200, widget: 'themed', colorScheme: 'dark', fontScale: 1.25 })
    )
  );
  check('loader resolved ok with colorScheme & fontScale', loadEnv.ok === true);
  check('loader saw colorScheme="dark"', loadEnv.data?.schemeSeen === 'dark');
  check('loader saw fontScale=1.25', loadEnv.data?.scaleSeen === 1.25);
  check('loader fetch received mode=dark', fetchCalls.some((c) => c.url.includes('mode=dark')));
}

{
  const policy = JSON.parse(runtime.getPolicy('replace'));
  const load = JSON.parse(await runtime.load('replace', '{}'));
  const replaced = runtime.render('{}', '{"widget":"replace"}');
  check(
    'registration replaces component, loader and policy together',
    replaced.error === null && load.ok && load.data === null && policy.kind === 'never'
  );
}

{
  const snapshot = JSON.parse(await runtime.load('snapshot', '{"storage":{"city":"Paris"}}'));
  check(
    'loader and storage accessor read the same snapshot',
    snapshot.data.storage.city === 'Paris' && snapshot.data.city === 'Paris'
  );
  const invalid = JSON.parse(await runtime.load('snapshot', '{"props":[],"storage":[]}'));
  assert.deepEqual(invalid.data, { props: {}, storage: {}, city: 'unset' });
}

// ── 3. Async & Sync defineAction ────────────────────────────────────────────
{
  const syncRet = runtime.invokeAction('syncBump', '{"by":3}', '{"count":10}');
  check('sync action returns plain string (not Promise)', typeof syncRet === 'string');
  const syncEnv = JSON.parse(syncRet);
  check('sync action mutates storage (10 -> 13)', syncEnv.ok === true && syncEnv.state?.count === 13);

  const invalidState = JSON.parse(runtime.invokeAction('syncBump', '[]', '[]'));
  assert.deepEqual(invalidState.state, { count: 1 });

  const asyncRet = runtime.invokeAction('asyncFetchAction', '{"id":"42"}', '{"existing":true}');
  check('async action returns a Promise', asyncRet && typeof asyncRet.then === 'function');
  const asyncEnv = JSON.parse(await asyncRet);
  check('async action resolved ok after await fetch()', asyncEnv.ok === true && asyncEnv.result?.okTitle === 'Fetched Widget Item');
  check(
    'async action persisted post-await setWidgetStorage without losing existing keys',
    asyncEnv.state?.fetchedTitle === 'Fetched Widget Item' && asyncEnv.state?.existing === true
  );
  check('async action issued fetch for id=42', fetchCalls.some((c) => c.url.endsWith('/items/42')));

  const failRet = runtime.invokeAction('asyncFailingAction', '{}', '{}');
  check('failing async action returns a Promise', failRet && typeof failRet.then === 'function');
  const failEnv = JSON.parse(await failRet);
  check('failing async action resolves (never rejects) to {ok:false, error}', failEnv.ok === false && failEnv.error === 'network boom');
}

// Serialization failures must resolve to the same envelope as a thrown error.
for (const name of ['cyclicResult', 'cyclicState', 'emptyError']) {
  const action = JSON.parse(await runtime.invokeAction(name, '{}', '{}'));
  check(name + ' returns an action error without state',
    action.ok === false && action.error?.length > 0 && !('state' in action));
}
for (const name of ['cycle', 'emptyLoader']) {
  const load = JSON.parse(await runtime.load(name, '{}'));
  check(name + ' returns a loader error without data',
    load.ok === false && load.error?.length > 0 && !('data' in load));
}

// 4. A failure must only affect the frame that produced it.
{
  const render = (widget) =>
    runtime.render('{}', JSON.stringify({ width: 300, height: 200, widget }), '{}');
  check('message-less Error triggers native fallback', render('emptyError').error?.length > 0);

  const crash = render('crash');
  const crashTree = JSON.parse(crash.treeJson);
  check('crashing widget returns fallback error card tree',
    crashTree[0]?.children?.[0]?.children?.[0]?.text?.includes('intentional widget crash'));
  check('unregistered widget error includes name', render('missing').error?.includes('missing'));
  check('next valid render succeeds', render('themed').error === null);
  check('crash message belongs to the original frame', crash.error === 'intentional widget crash');
}

// ── 5. Native release/security static contract checks ───────────────────────
{
  const pkgRoot = resolve(root, 'packages/react-native-widget');
  const gradle = readFileSync(resolve(pkgRoot, 'android/build.gradle'), 'utf8');
  check('android/build.gradle removes hardcoded abiFilters', !gradle.includes('abiFilters'));
  check('android/build.gradle wires consumerProguardFiles', gradle.includes("consumerProguardFiles 'consumer-rules.pro'"));
  check('android/build.gradle does not hardcode react-android:0.83.6', !gradle.includes('react-android:0.83.6'));
  check('android/build.gradle does not hardcode hermes-android:0.14.1', !gradle.includes('hermes-android:0.14.1'));

  const proguard = readFileSync(resolve(pkgRoot, 'android/consumer-rules.pro'), 'utf8');
  for (const sym of ['HermesWidgetHost', 'RnwFetcher', 'RnwTextMeasurer', 'RefreshWorker', 'BaseWidgetProvider', 'WidgetActionReceiver', 'ReactWidgetCenterModule', '$$serializer']) {
    check(`consumer-rules.pro keeps ${sym}`, proguard.includes(sym));
  }

  const manifest = readFileSync(resolve(pkgRoot, 'android/src/main/AndroidManifest.xml'), 'utf8');
  check('AndroidManifest registers WidgetActionReceiver', manifest.includes('com.appsent.widget.WidgetActionReceiver'));
  check('WidgetActionReceiver is non-exported', /WidgetActionReceiver[\s\S]*android:exported="false"/.test(manifest));

  const providerKt = readFileSync(resolve(pkgRoot, 'android/src/main/java/com/appsent/widget/BaseWidgetProvider.kt'), 'utf8');
  check('BaseWidgetProvider does not handle WidgetActions.ACTION', !providerKt.includes('WidgetActions.ACTION'));
  check('BaseWidgetProvider does not spawn unbounded Thread { ... }.start()', !/Thread\s*\{/.test(providerKt));

  const iosHostMm = readFileSync(resolve(pkgRoot, 'ios/Sources/RNWidgetHost/RNWidgetHermesHost.mm'), 'utf8');
  check('iOS host sets 2MB init heap', iosHostMm.includes('kInitHeapBytes = 2u << 20'));
  check('iOS host caps the Hermes heap at 16MB', iosHostMm.includes('kMaxHeapBytes = 16u << 20'));
  check('iOS host guards NSLog/public console under #if DEBUG', iosHostMm.includes('#if DEBUG') && iosHostMm.includes('%{private}s'));
  check('iOS UrlSessionHttp invalidates session in destructor', iosHostMm.includes('~UrlSessionHttp() override'));

  const errorsCpp = readFileSync(resolve(pkgRoot, 'native/host-core/src/Errors.cpp'), 'utf8');
  check('Errors.cpp emits canonical rgba() colors for error cards', errorsCpp.includes('rgba(127,29,29,1)') && errorsCpp.includes('rgba(254,202,202,1)') && !errorsCpp.includes('#7F1D1D'));

  const rendererKt = readFileSync(resolve(pkgRoot, 'android/src/main/java/com/appsent/widget/rendering/TextRenderer.kt'), 'utf8');
  check('WidgetRenderer does not call non-remotable setSingleLine', !rendererKt.includes('"setSingleLine"'));
  check('WidgetRenderer uses single-line XML layouts for start/middle ellipsize', rendererKt.includes('rnw_text_start_single') && rendererKt.includes('rnw_text_middle_single'));
  check('WidgetRenderer always stamps default 14sp fontSize', rendererKt.includes('DEFAULT_FONT_SIZE_SP'));

  const schedulerKt = readFileSync(resolve(pkgRoot, 'android/src/main/java/com/appsent/widget/RefreshScheduler.kt'), 'utf8');
  check('RefreshScheduler delays initial periodic tick by interval', schedulerKt.includes('.setInitialDelay(interval, TimeUnit.MILLISECONDS)'));
  check('RefreshScheduler AtDates sorts ascending and caps at MAX_DATED_WORK', /\.filter\s*\{\s*it\s*>\s*now\s*\}[\s\S]*\.sorted\(\)[\s\S]*\.take\(MAX_DATED_WORK\)/.test(schedulerKt));

  check(
    'BaseWidgetProvider data-driven onUpdate renders static placeholder without saving LKG on first placement',
    providerKt.includes('saveLKG = false') && providerKt.includes('staticOnly = true') && providerKt.includes('storage.loadLKG(lkgKey) == null')
  );
  check(
    'BaseWidgetProvider synchronizes per-widget LKG check/save + updateAppWidget across executors',
    providerKt.includes('synchronized(updateLockFor(id))') && providerKt.includes('updateLocks.remove(id)')
  );
  check(
    'BaseWidgetProvider finishes goAsync() safely and guards WidgetTree.parse with runCatching',
    providerKt.includes('pending?.finish()') && !/[^?]pending\.finish\(\)/.test(providerKt) && providerKt.includes('runCatching { WidgetTree.parse(result.treeJson) }') &&
      providerKt.includes('pair.decode()') && providerKt.includes('AppearanceTrees.fromSnapshot')
  );

  const { normalizeOpts, renderAndroidWidgetProvider } = await import(
    '../packages/react-native-widget/plugin/build/withWidget.js'
  );
  const { androidWidgets } = normalizeOpts(
    { widgets: [{ name: 'sample' }, { name: 'weather', dataDriven: true }] },
    {}
  );
  check(
    'Config plugin emits widgetName() for static and data-driven Android providers',
    androidWidgets.every(widget => renderAndroidWidgetProvider(widget).includes(
      `override fun widgetName(): String = "${widget.name}"`
    ))
  );
  const logoProviderPath = resolve(root, 'example/android/app/src/main/java/com/appsent/widgetexample/RnwLogoWidgetProvider.kt');
  const sampleProviderPath = resolve(root, 'example/android/app/src/main/java/com/appsent/widgetexample/RnwSampleWidgetProvider.kt');
  if (existsSync(logoProviderPath) && existsSync(sampleProviderPath)) {
    const logoProviderKt = readFileSync(logoProviderPath, 'utf8');
    const sampleProviderKt = readFileSync(sampleProviderPath, 'utf8');
    check('Example static Android providers override widgetName()', logoProviderKt.includes('override fun widgetName(): String = "logo"') && sampleProviderKt.includes('override fun widgetName(): String = "sample"'));
  }

  const storageKt = readFileSync(resolve(pkgRoot, 'android/src/main/java/com/appsent/widget/WidgetStorage.kt'), 'utf8');
  check('WidgetStorage.jsonValuesEqual handles JSONObject and JSONArray structurally', storageKt.includes('a is JSONObject && b is JSONObject') && storageKt.includes('a is JSONArray && b is JSONArray'));

  const androidHostCpp = readFileSync(resolve(pkgRoot, 'android/src/main/cpp/HermesWidgetHost.cpp'), 'utf8');
  check('Android JNI host uses UTF-8 safe toJStringUtf8 for fontWeight', androidHostCpp.includes('toJStringUtf8(ownerEnv, req.fontWeight)'));

  const timelineSwift = readFileSync(resolve(pkgRoot, 'ios/Sources/RNWidget/RNWTimelineProvider.swift'), 'utf8');
  check('RNWTimelineProvider captures trait metrics before DispatchQueue.global', timelineSwift.indexOf('let request = TimelineRequest(') >= 0 &&
    timelineSwift.indexOf('let request = TimelineRequest(') < timelineSwift.indexOf('DispatchQueue.global') &&
    timelineSwift.includes('let colorScheme = RNWidgetMetrics.currentColorScheme()'));
  check('RNWTimelineProvider renders both color schemes in single boot', timelineSwift.includes('renderBothColorSchemes: true'));
  check('RNWTimelineProvider disables saveLKG for .load gallery snapshots', timelineSwift.includes('allowSaveLKG = false'));
  check('RNWWidgetView switches light/dark via @Environment(\\.colorScheme)', timelineSwift.includes('@Environment(\\.colorScheme)'));

  if (process.platform === 'darwin') {
    const {execFileSync} = await import('node:child_process');
    const {mkdtempSync, rmSync} = await import('node:fs');
    const {tmpdir} = await import('node:os');
    const scratch = mkdtempSync(resolve(tmpdir(), 'rnw-swift-tests-'));
    const executable = resolve(scratch, 'cache-tests');
    try {
      const sources = ['JSONValue', 'WidgetNode', 'WidgetSnapshotCache'].map(name =>
        resolve(pkgRoot, 'ios/Sources/RNWidget', name + '.swift')
      );
      execFileSync('xcrun', ['--sdk', 'macosx', 'swiftc', ...sources,
        resolve(pkgRoot, 'ios/Tests/WidgetSnapshotCacheTests.swift'),
        '-module-cache-path', resolve(scratch, 'cache'), '-o', executable]);
      execFileSync(executable);
      check('iOS snapshots preserve dark-only fallback, configuration isolation and placeholders', true);
      const devTests = resolve(scratch, 'dev-bundle-tests');
      execFileSync('xcrun', ['--sdk', 'macosx', 'swiftc', '-DDEBUG',
        resolve(pkgRoot, 'ios/Sources/RNWidget/DevBundle.swift'),
        resolve(pkgRoot, 'ios/Tests/DevBundleTests.swift'),
        '-module-cache-path', resolve(scratch, 'cache'), '-o', devTests]);
      execFileSync(devTests);
      check('iOS staged bundles are shared only within the current installation', true);
      const assetTests = resolve(scratch, 'asset-tests');
      execFileSync('xcrun', ['--sdk', 'macosx', 'swiftc',
        resolve(pkgRoot, 'ios/Sources/RNWidget/RNWidgetStorage.swift'),
        resolve(pkgRoot, 'ios/Sources/RNWidget/WidgetAssets.swift'),
        resolve(pkgRoot, 'ios/Tests/WidgetAssetsTests.swift'),
        '-module-cache-path', resolve(scratch, 'cache'), '-o', assetTests]);
      execFileSync(assetTests);
      check('iOS widget assets validate names, restrict file access and replace atomically', true);
    } finally {
      rmSync(scratch, {recursive: true, force: true});
    }
  }

  const iosStyleSwift = readFileSync(resolve(pkgRoot, 'ios/Sources/RNWidget/Style.swift'), 'utf8');
  check(
    'Style.swift trims whitespace in fontWeight, textAlignment, and textFrameAlignment and guards finite numeric weights',
    (iosStyleSwift.match(/trimmingCharacters\(in: \.whitespacesAndNewlines\)\.lowercased\(\)/g) || []).length >= 3 &&
      iosStyleSwift.includes('n.isFinite')
  );

  const iosStorageSwift = readFileSync(resolve(pkgRoot, 'ios/Sources/RNWidget/RNWidgetStorage.swift'), 'utf8');
  check('RNWidgetStorage scopes LKG by cellSize and variant', iosStorageSwift.includes('cellSize: CGSize?') && iosStorageSwift.includes('variant: String?'));
}

assert.equal(failed, 0, `${failed} check(s) failed`);
console.log(`\nAll ${passed} Tier 1 hardening checks passed ✅`);
