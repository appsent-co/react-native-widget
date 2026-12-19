// Unit test for the unified `widgets` config — the single source of truth that
// generates BOTH the iOS WidgetBundle (index.swift) and the Android
// receivers/providers from one list. Every widget requires a unique `name`.
// Drives the plugin's PURE resolvers/generators directly (no `expo prebuild`),
// so it runs in plain node.
//
// Run: node test/widgets-gen.test.mjs   (after `pnpm build:plugin`)

import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// Named exports off the COMPILED plugin (tsc → plugin/build/, CommonJS).
const {
  normalizeOpts,
  resolveIosWidgets,
  renderIosWidgetBundle,
  renderAndroidWidgetProvider,
  kotlinString,
  xmlEscape,
} = require('../packages/react-native-widget/plugin/build/withWidget.js');

const config = {
  ios: { bundleIdentifier: 'com.appsent.widgetexample' },
  android: { package: 'com.appsent.widgetexample' },
};

let failures = 0;
function check(label, fn) {
  try {
    fn();
    console.log(`PASS  ${label}`);
  } catch (err) {
    failures++;
    console.log(`FAIL  ${label}\n        ${err.message}`);
  }
}

// ── 1. Unified `widgets` drives BOTH platforms ─────────────────────────────
const opts = normalizeOpts(
  {
    widgets: [
      { name: 'sample', props: { greeting: 'Hi' }, displayName: 'RN Widget', description: 'Default.' },
      { name: 'logo', displayName: 'RN Logo', description: 'Logo.' },
      { name: 'weather', dataDriven: true, displayName: 'RN Weather', description: 'Weather.' },
    ],
  },
  config
);

check('Android: classNames derived from names', () => {
  assert.deepEqual(
    opts.androidWidgets.map((w) => w.className),
    ['RnwSampleWidgetProvider', 'RnwLogoWidgetProvider', 'RnwWeatherWidgetProvider']
  );
});
check('Android: infoResource derived per class', () => {
  assert.deepEqual(
    opts.androidWidgets.map((w) => w.infoResource),
    ['rnw_sample_widget_provider_info', 'rnw_logo_widget_provider_info', 'rnw_weather_widget_provider_info']
  );
});
check('Android: name + dataDriven threaded', () => {
  assert.equal(opts.androidWidgets[1].name, 'logo');
  assert.equal(opts.androidWidgets[2].dataDriven, true);
  assert.equal(opts.androidWidgets[0].dataDriven, false);
});
check('Android: propsJSON resolved from spec.props (mirrors iOS)', () => {
  assert.equal(opts.androidWidgets[0].propsJSON, '{"greeting":"Hi"}');
  assert.equal(opts.androidWidgets[1].propsJSON, '{}', 'no props → "{}"');
  assert.equal(opts.androidWidgets[2].propsJSON, '{}', 'data-driven still resolves "{}"');
});

// ── 1a. Generated Android provider Kotlin (.kt) ─────────────────────────────
check('Android provider: static widget with props emits widgetName() and rootProps()', () => {
  const kt = renderAndroidWidgetProvider(opts.androidWidgets[0]);
  assert.ok(kt.includes('class RnwSampleWidgetProvider : BaseWidgetProvider()'));
  assert.ok(kt.includes('HermesWidgetHost(context, "widget.bundle.js", "sample")'));
  assert.ok(kt.includes('override fun rootProps(context: Context): String = "{\\"greeting\\":\\"Hi\\"}"'));
  assert.ok(kt.includes('override fun widgetName(): String = "sample"'));
  assert.ok(!kt.includes('override fun isDataDriven()'));
});
check('Android provider: static widget without props emits widgetName() without rootProps()', () => {
  const kt = renderAndroidWidgetProvider(opts.androidWidgets[1]);
  assert.ok(kt.includes('class RnwLogoWidgetProvider : BaseWidgetProvider()'));
  assert.ok(kt.includes('HermesWidgetHost(context, "widget.bundle.js", "logo")'));
  assert.ok(kt.includes('override fun widgetName(): String = "logo"'));
  assert.ok(!kt.includes('override fun rootProps('));
  assert.ok(!kt.includes('override fun isDataDriven()'));
});
check('Android provider: data-driven widget emits isDataDriven() and widgetName() without rootProps()', () => {
  const kt = renderAndroidWidgetProvider(opts.androidWidgets[2]);
  assert.ok(kt.includes('class RnwWeatherWidgetProvider : BaseWidgetProvider()'));
  assert.ok(kt.includes('HermesWidgetHost(context, "widget.bundle.js", "weather")'));
  assert.ok(kt.includes('override fun isDataDriven(): Boolean = true'));
  assert.ok(kt.includes('override fun widgetName(): String = "weather"'));
  assert.ok(!kt.includes('override fun rootProps('));
});
check('Android provider: escapes Kotlin `$` in widgetName() when androidClassName is overridden', () => {
  const custom = normalizeOpts(
    { widgets: [{ name: 'usd$rate', androidClassName: 'RnwUsdRateWidgetProvider', iosKind: 'RNWUsdRateWidget' }] },
    config
  );
  const kt = renderAndroidWidgetProvider(custom.androidWidgets[0]);
  assert.ok(kt.includes('HermesWidgetHost(context, "widget.bundle.js", "usd\\$rate")'));
  assert.ok(kt.includes('override fun widgetName(): String = "usd\\$rate"'));
});
check('Android provider: parameter-like tokens inside props remain literal', () => {
  const props = { text: '<widgetNameOverride> <defaultConfigOverride> $& $1' };
  const { androidWidgets } = normalizeOpts({ widgets: [{ name: 'a', props }] }, config);
  const generated = renderAndroidWidgetProvider(androidWidgets[0]);
  assert.ok(generated.includes(kotlinString(JSON.stringify(props))));
  assert.equal(generated.match(/override fun widgetName/g).length, 1);
});
check('idempotent: renderAndroidWidgetProvider is deterministic', () => {
  assert.equal(
    renderAndroidWidgetProvider(opts.androidWidgets[0]),
    renderAndroidWidgetProvider(opts.androidWidgets[0])
  );
});

// ── 1b. Kotlin string-literal escaping for embedded JSON (Android rootProps) ──
// Unlike Swift, Kotlin interpolates `$` inside plain "..." literals, so the
// escaper MUST escape `$` (else JSON props break compilation or mangle values).
check('kotlinString: returns a quoted literal; emoji pass through, quotes escaped', () => {
  const json = JSON.stringify({ greeting: 'Hello from app.json 👋' });
  // Whole result is a double-quoted Kotlin literal.
  assert.equal(kotlinString(json), '"{\\"greeting\\":\\"Hello from app.json 👋\\"}"');
});
check('kotlinString: `$` is escaped as \\$ (no Kotlin interpolation)', () => {
  const json = JSON.stringify({ a: '$x ${y}' });
  const lit = kotlinString(json);
  assert.ok(lit.includes('\\$x'), 'a bare $ must become \\$');
  assert.ok(lit.includes('\\${y}'), 'a ${...} must be escaped so Kotlin does not interpolate');
  assert.ok(!/[^\\]\$\{/.test(lit), 'no unescaped ${ may remain');
});
check('kotlinString: backslash + control chars escaped', () => {
  assert.equal(kotlinString('a\\b'), '"a\\\\b"');
  assert.equal(kotlinString(''), '"\\u0001\\u0007"');
  assert.equal(kotlinString('tab\tnl\n'), '"tab\\tnl\\n"');
});
check('xmlEscape: &/<>/quotes escaped for Info.plist', () => {
  assert.equal(xmlEscape('News & Weather'), 'News &amp; Weather');
  assert.equal(xmlEscape('a < b > c'), 'a &lt; b &gt; c');
  assert.equal(xmlEscape(`"q" 'a'`), '&quot;q&quot; &apos;a&apos;');
});
check('iOS: kinds derived from names', () => {
  assert.deepEqual(
    opts.iosWidgets.map((w) => w.kind),
    ['RNWSampleWidget', 'RNWLogoWidget', 'RNWWeatherWidget']
  );
});

// ── 2. Generated index.swift reflects the widgets ──────────────────────────
const swift = renderIosWidgetBundle(opts.iosWidgets);
check('Swift: WidgetBundle header + @main present', () => {
  assert.ok(swift.includes('import RNWidget'));
  assert.ok(swift.includes('@main'));
  assert.ok(swift.includes('struct RNWWidgetBundle: WidgetBundle'));
  assert.ok(swift.includes('DO NOT EDIT'));
});
check('Swift: every widget instantiated in the bundle body', () => {
  for (const k of ['RNWSampleWidget()', 'RNWLogoWidget()', 'RNWWeatherWidget()']) {
    assert.ok(swift.includes(k), `missing ${k}`);
  }
});
check('Swift: logo is a named static widget', () => {
  assert.ok(swift.includes('struct RNWLogoWidget: Widget'));
  assert.ok(swift.includes('widgetName: "logo"'));
});
check('Swift: weather is data-driven (.load)', () => {
  assert.ok(swift.includes('struct RNWWeatherWidget: Widget'));
  assert.ok(swift.includes('widgetName: "weather"'));
  assert.ok(swift.includes('mode: .load'));
});
check('Swift: sample widget passes static propsJSON (escaped string literal)', () => {
  assert.ok(
    swift.includes('mode: .render(propsJSON: "{\\"greeting\\":\\"Hi\\"}")'),
    'props not inlined as an escaped Swift string literal'
  );
  assert.ok(!swift.includes('#"'), 'must not use Swift raw strings (injection risk)');
});
check('Swift: display names + families rendered', () => {
  assert.ok(swift.includes('.configurationDisplayName("RN Logo")'));
  assert.ok(swift.includes('.supportedFamilies([.systemMedium])'));
});

check('Swift: control characters use valid Unicode scalar escapes', () => {
  const generated = renderIosWidgetBundle(resolveIosWidgets([
    { name: 'a', displayName: 'first\bsecond\fthird\u0001' },
  ]));
  assert.ok(generated.includes('first\\u{8}second\\u{c}third\\u{1}'));
});

// ── 3. Name validation (required, non-empty, unique) — via normalizeOpts ────
check('validation: `widgets` is required (missing → throws)', () => {
  assert.throws(() => normalizeOpts({}, config), /`widgets` option is required/);
  assert.throws(() => normalizeOpts({ widgets: [] }, config), /`widgets` option is required/);
});
check('validation: every widget needs a non-empty name', () => {
  assert.throws(() => normalizeOpts({ widgets: [{}] }, config), /needs a non-empty `name`/);
  assert.throws(() => normalizeOpts({ widgets: [{ name: '  ' }] }, config), /needs a non-empty `name`/);
});
check('validation: duplicate names throw', () => {
  assert.throws(
    () => normalizeOpts({ widgets: [{ name: 'logo' }, { name: 'logo' }] }, config),
    /two widgets share the name "logo"/
  );
});
check('validation: a name producing an invalid identifier throws', () => {
  assert.throws(
    () => normalizeOpts({ widgets: [{ name: 'my-widget-' }] }, config),
    /invalid (iOS widget kind|Android provider class)/
  );
  assert.throws(
    () => normalizeOpts({ widgets: [{ name: 'bad!name' }] }, config),
    /invalid (iOS widget kind|Android provider class)/
  );
});

// ── 4. iOS resolver guards (families + iosKind collisions) ──────────────────
check('validation: extension floor and grid bounds', () => {
  assert.throws(() => normalizeOpts({
    widgets: [{ name: 'clock' }], iosDeploymentTarget: '16.4',
  }, config), /extension target/);
  for (const size of [{ width: 0 }, { height: 1.5 }, { minWidth: 3 }, { maxHeight: 1 }]) {
    assert.throws(() => normalizeOpts({
      widgets: [{ name: 'clock', androidSize: { width: 2, height: 2, ...size } }],
    }, config), /androidSize/);
  }
});
check('validation: invalid iOS family throws at eval time', () => {
  assert.throws(
    () => resolveIosWidgets([{ name: 'x', families: ['systemHuge'] }]),
    /invalid iOS widget family/
  );
});
check('validation: colliding explicit iosKind overrides throw', () => {
  assert.throws(
    () => resolveIosWidgets([{ name: 'a', iosKind: 'RNWDup' }, { name: 'b', iosKind: 'RNWDup' }]),
    /duplicate iOS widget kind/
  );
});

check('validation: duplicate Android provider classes or resources fail before file writes', () => {
  const invalid = (a, b, expected) => assert.throws(
    () => normalizeOpts({ widgets: [{ name: 'a', ...a }, { name: 'b', ...b }] }, config),
    expected
  );
  invalid({ androidClassName: 'RnwBWidgetProvider' }, {}, /duplicate Android provider class/);
  invalid({ androidClassName: 'MyABC' }, { androidClassName: 'My_ABC' }, /duplicate Android info resource/);
  invalid({ androidInfoResource: 'rnw_b_widget_provider_info' }, {}, /duplicate Android info resource/);
  invalid({ androidInfoResource: 'Bad-name' }, {}, /Resource name/);
});
check('validation: generated Swift intent and bundle names cannot collide with widget kinds', () => {
  assert.throws(() => resolveIosWidgets([{ name: 'a', iosKind: 'RNWWidgetBundle' }]), /duplicate iOS/);
  assert.throws(() => resolveIosWidgets([
    { name: 'a', iosKind: 'A', configParams: [{ name: 'city', title: 'City' }] },
    { name: 'b', iosKind: 'AConfigIntent' },
  ]), /duplicate iOS/);
  assert.throws(() => resolveIosWidgets([{ name: 'a', families: [] }]), /invalid iOS widget family/);
});
check('both platforms use the same serialized props and validated defaults', () => {
  let calls = 0;
  const { androidWidgets, iosWidgets } = normalizeOpts({ widgets: [{
    name: 'weather',
    props: { toJSON: () => ({ calls: ++calls }) },
    configParams: [{ name: 'city', title: 'City', default: 'Lyon' }],
  }] }, config);
  assert.equal(calls, 1);
  assert.equal(androidWidgets[0].propsJSON, iosWidgets[0].propsJSON);
  assert.equal(JSON.parse(androidWidgets[0].defaultConfigJSON).city, iosWidgets[0].configParams[0].defaultValue);
});

// ── 5. Idempotency ─────────────────────────────────────────────────────────
check('idempotent: renderIosWidgetBundle is deterministic', () => {
  assert.equal(renderIosWidgetBundle(opts.iosWidgets), renderIosWidgetBundle(opts.iosWidgets));
});

// ── 6. Regression: propsJSON must not break out of the Swift literal ────────
// Props containing `"#` would prematurely close the old raw string (#"..."#);
// a standard escaped literal must instead round-trip exactly.
check('regression: props containing #/" produce a safe, escaped Swift literal', () => {
  const props = { msg: 'has"# and \\ in it' };
  const iw = resolveIosWidgets([{ name: 'edgy', props }]);
  const out = renderIosWidgetBundle(iw);
  assert.ok(!out.includes('#"'), 'raw string used — injection risk');
  const m = out.match(/propsJSON: ("(?:[^"\\]|\\.)*")/);
  assert.ok(m, 'propsJSON literal not found / not a standard string literal');
  assert.deepEqual(JSON.parse(JSON.parse(m[1])), props, 'propsJSON did not round-trip');
});

check('Swift keywords compile as configuration fields and keep their JSON names', () => {
  const widgets = resolveIosWidgets([{
    name: 'weather',
    configParams: [{ name: 'guard', title: 'Guard' }],
  }]);
  const swift = renderIosWidgetBundle(widgets);
  assert.ok(swift.includes('var `guard`: String'));
  assert.ok(swift.includes('"guard": intent.`guard`'));
  if (process.platform === 'darwin') {
    execFileSync('xcrun', ['swiftc', '-frontend', '-parse', '-'], { input: swift });
  }
});

if (failures > 0) {
  console.error(`\nwidgets-gen: ${failures} check(s) FAILED`);
  process.exit(1);
} else {
  console.log('\nwidgets-gen OK ✅ — one named `widgets` list drives iOS + Android.');
  process.exit(0);
}
