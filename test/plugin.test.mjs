// Smoke / contract test for the Expo config plugin. Runs the plugin against a
// stub Expo config wired to a real temp `projectRoot` (so the apple-targets
// reuse + on-disk scaffolding actually happen) and asserts the design contract
// in docs/expo-migration/PLAN.md ("Tests" section):
//
//   • returns a config; iOS + Android mods are registered.
//   • the iOS widget target scaffold (expo-target.config.js / index.swift /
//     pods.rb) is written under targets/widget/, with the resolved nativePodPath
//     in pods.rb and `import RNWidget` + `@main` in index.swift.
//   • the App Group lands on config.ios.entitlements AND on the target config.
//   • @bacons/apple-targets composed internally (Podfile + xcode mods present).
//   • Android has a manifest mod + a dangerous (bundle-copy / scaffold) mod.
//   • the whole thing is idempotent (no duplicate app groups, no throw).
//
//   node test/plugin.test.mjs
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { mkdtempSync, statSync, rmSync, existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);

// Require the plugin via its published entry, the same way Expo resolves it.
// (app.plugin.js loads plugin/build/withWidget.js — `pnpm build:plugin` first.)
const withWidget = require('../packages/react-native-widget/app.plugin.js');

assert.equal(typeof withWidget, 'function', 'plugin entry must export a function');

// Fixed constants from the migration spec (every file must agree on these).
const APP_GROUP = 'group.com.appsent.widgetexample';
const APP_GROUPS_KEY = 'com.apple.security.application-groups';
const NATIVE_POD_PATH = '../../';
// `widgets` is required (each widget needs a unique name); minimal list for the
// contract test (we assert scaffold/mods, not per-widget generation).
const WIDGETS = [{ name: 'sample', iosKind: 'Daily Schedule' }];

/**
 * Build a fresh stub Expo config rooted at `tmpDir`. Each invocation returns a
 * brand-new object with an empty `mods: {}` so it can be composed from scratch.
 *
 * Re-composing an already-composed config would throw INVALID_MOD_ORDER:
 * @bacons/apple-targets installs an Xcode base-mod *provider* (which must be the
 * last mod added), so the only sound way to re-run the plugin against the same
 * project — and the way Expo actually re-runs plugins — is on a fresh config.
 */
function freshConfig(tmpDir) {
  return {
    name: 'RN Widget Example',
    slug: 'widget-example',
    ios: { bundleIdentifier: 'com.appsent.widgetexample', entitlements: {} },
    android: { package: 'com.appsent.widgetexample' },
    // Mods accumulate here as the plugin composes withEntitlementsPlist /
    // apple-targets / withDangerousMod / withAndroidManifest.
    mods: {},
    // apple-targets globs targets/*/expo-target.config.js relative to this.
    _internal: { projectRoot: tmpDir },
  };
}

/**
 * Create a temp projectRoot with a stub widget bundle on disk (so any
 * bundle-existence checks pass) and return a fresh config + the dir.
 */
function makeProject() {
  const tmpDir = mkdtempSync(path.join(tmpdir(), 'rnw-plugin-'));
  // A tiny stub bundle at the default plugin bundlePath (widget/dist/...).
  const distDir = path.join(tmpDir, 'widget', 'dist');
  mkdirSync(distDir, { recursive: true });
  writeFileSync(path.join(distDir, 'widget.bundle.js'), '// stub widget bundle\n');
  return { config: freshConfig(tmpDir), tmpDir };
}

// ───────────────────────────────────────────────────────────────────────────
// 1) Primary invocation with the in-repo nativePodPath override.
// ───────────────────────────────────────────────────────────────────────────
const { config, tmpDir } = makeProject();
config.version = '6.2.3';
config.ios.buildNumber = '42';
writeFileSync(path.join(tmpDir, 'Nunito-Regular.ttf'), 'test face');
const out = withWidget(config, {
  fonts: ['Nunito-Regular.ttf'],
  nativePodPath: NATIVE_POD_PATH,
  iosWidgetDisplayName: 'News & <Weather>',
  widgets: WIDGETS,
});

assert.ok(out, 'plugin must return a config');
assert.equal(out.name, 'RN Widget Example', 'plugin must preserve config fields');
assert.ok(out.mods, 'plugin must attach mods');
assert.ok(out.mods.ios, 'plugin must register iOS mods');
assert.ok(out.mods.android, 'plugin must register Android mods');

// ── iOS widget target scaffold written to disk ──────────────────────────────
const targetDir = path.join(tmpDir, 'targets', 'widget');
const expoTargetConfigPath = path.join(targetDir, 'expo-target.config.js');
const indexSwiftPath = path.join(targetDir, 'index.swift');
const podsRbPath = path.join(targetDir, 'pods.rb');

assert.ok(existsSync(expoTargetConfigPath), 'scaffold: targets/widget/expo-target.config.js must exist');
assert.ok(existsSync(indexSwiftPath), 'scaffold: targets/widget/index.swift must exist');
const plistText = readFileSync(path.join(targetDir, 'Info.plist'), 'utf8');
assert.match(plistText, /<string>6\.2\.3<\/string>/);
assert.match(plistText, /<string>42<\/string>/);
assert.match(plistText, /Nunito-Regular\.ttf/);
assert.equal(readFileSync(path.join(targetDir, 'Nunito-Regular.ttf'), 'utf8'), 'test face');
assert.match(readFileSync(indexSwiftPath, 'utf8'), /struct RNWSampleWidget: Widget\s*\{\s*let kind = "Daily Schedule"/);
assert.ok(existsSync(podsRbPath), 'scaffold: targets/widget/pods.rb must exist');

assert.ok(readFileSync(path.join(targetDir, 'Info.plist'), 'utf8').includes('News &amp; &lt;Weather&gt;'));

// pods.rb attaches the RNWidget pod at the resolved nativePodPath.
const podsRb = readFileSync(podsRbPath, 'utf8');
assert.ok(podsRb.includes("pod 'RNWidget'"), "pods.rb must attach pod 'RNWidget'");
assert.ok(podsRb.includes(NATIVE_POD_PATH), 'pods.rb must reference the resolved nativePodPath');
// CocoaPods refuses an app and an extension that don't both use frameworks.
assert.match(podsRb, /podfile_properties\['ios\.useFrameworks'\]/);
assert.match(podsRb, /^use_frameworks! :linkage => linkage\.to_sym if linkage$/m);

// index.swift is the WidgetBundle importing the pod module.
const indexSwift = readFileSync(indexSwiftPath, 'utf8');
assert.ok(indexSwift.includes('import RNWidget'), "index.swift must `import RNWidget` (the pod module)");
assert.ok(indexSwift.includes('@main'), 'index.swift must declare the @main WidgetBundle');

// expo-target.config.js evaluates to a widget target carrying the app group.
const targetConfig = require(expoTargetConfigPath);
const evaluated = typeof targetConfig === 'function' ? targetConfig(out) : targetConfig;
assert.equal(typeof evaluated, 'object', 'expo-target.config.js must evaluate to an object');
assert.equal(evaluated.type, 'widget', "expo-target.config.js type must be 'widget'");
assert.equal(evaluated.displayName, 'News & <Weather>');
const targetGroups = evaluated.entitlements?.[APP_GROUPS_KEY];
assert.ok(Array.isArray(targetGroups), 'target entitlements must carry an app-groups array');
assert.ok(
  targetGroups.includes(APP_GROUP),
  `target entitlements app-group must include ${APP_GROUP}`
);

// ── App Group mirrored onto the host app's iOS entitlements ──────────────────
const appGroups = out.ios?.entitlements?.[APP_GROUPS_KEY];
assert.ok(Array.isArray(appGroups), 'config.ios.entitlements app-groups must be an array');
assert.ok(
  appGroups.includes(APP_GROUP),
  `config.ios.entitlements app-groups must include ${APP_GROUP}`
);

// ── iOS mods: entitlements (App Group) + ≥1 dangerous mod (bundle copy) +
//    apple-targets composed (a Podfile mod and the xcode base mod). Tolerant of
//    exact mod key names — assert the contract, not the implementation. ────────
assert.equal(
  typeof out.mods.ios.entitlements,
  'function',
  'iOS App Group mod (entitlements) must be registered'
);
assert.equal(
  typeof out.mods.ios.dangerous,
  'function',
  'iOS must register ≥1 dangerous mod (bundle copy / scaffold / Podfile insert)'
);
// apple-targets reuse attaches the pod to the widget target via the Podfile and
// installs its xcode base mod. Accept either Podfile mod key the loader uses.
const iosPodfileMod = out.mods.ios.podfile ?? out.mods.ios.dangerous;
assert.equal(
  typeof iosPodfileMod,
  'function',
  'a Podfile-related iOS mod must be registered (apple-targets pod attach)'
);
const appleTargetsComposed =
  typeof out.mods.ios.xcodeProjectBeta2 === 'function' ||
  typeof out.mods.ios.podfile === 'function' ||
  typeof out.mods.ios.xcodeproj === 'function';
assert.ok(
  appleTargetsComposed,
  'apple-targets must be composed internally (an xcode/Podfile base mod present)'
);

const runIOSMod = async (name, modResults) => {
  const result = await out.mods.ios[name]({
    ...out, modResults,
    modRequest: { projectRoot: tmpDir, platformProjectRoot: path.join(tmpDir, 'ios') },
  });
  return result.modResults;
};
assert.equal(out.mods.ios.podfileProperties, undefined);
const podfile = await runIOSMod('podfile', {
  contents: "platform :ios, podfile_properties['ios.deploymentTarget'] || '15.1'\n" +
    "target 'App' do\n  pod 'RNWidget', :path => '../../'\nend\n",
});
assert.ok(podfile.contents.includes("podfile_properties['ios.deploymentTarget'] || '15.1'"));
assert.ok(podfile.contents.includes('apple-targets-extension-loader'));
assert.equal(podfile.contents.match(/pod 'RNWidget'/g).length, 1);
assert.equal(podfile.contents.match(/pod 'RNWidgetReactCenter'/g).length, 1);
const oncePatched = podfile.contents;
assert.equal((await runIOSMod('podfile', podfile)).contents, oncePatched);

// ── Android mods: manifest (<receiver>) + dangerous (provider/resources/bundle) ─
assert.equal(
  typeof out.mods.android.manifest,
  'function',
  'Android receiver mod (manifest) must be registered'
);
assert.equal(
  typeof out.mods.android.dangerous,
  'function',
  'Android scaffold/bundle-copy dangerous mod must be registered'
);

// Expo parses and writes resource strings. Preserve app-provided values and
// pass raw text to Expo, which escapes both XML and Android string literals.
const { XML } = require('@expo/config-plugins');
const local = withWidget(freshConfig(tmpDir), {
  manageAppleTarget: false,
  fonts: ['Nunito-Regular.ttf'],
  widgets: [{ name: 'clock', androidSize: { width: 2, height: 2, maxWidth: 4, maxHeight: 4 }, displayName: { en: 'Clock', fr: 'Heure & date' }, description: "Today’s <weather> & Tom's $& $1" }],
});
const runAndroidMod = async (name, modResults, target = local) => {
  const result = await target.mods.android[name]({
    ...target, modResults,
    modRequest: { projectRoot: tmpDir, platformProjectRoot: path.join(tmpDir, 'android') },
  });
  return result.modResults;
};
const custom = 'rnw_clock_widget_provider_info_label';
const strings = await runAndroidMod('strings', {
  resources: { string: [{ $: { name: custom }, _: 'Custom title' }] },
});
await runAndroidMod('strings', strings);
assert.equal(strings.resources.string.length, 3);
assert.equal(strings.resources.string.find(item => item.$.name === custom)._, 'Custom title');
const serialized = XML.format(strings);
assert.ok(serialized.includes('&lt;weather&gt; &amp;'));
assert.ok(serialized.includes("Tom\\'s $&amp; $1"));
assert.ok(!serialized.includes('&amp;amp;'));

const appNode = {
  $: { 'android:name': '.MainApplication' },
  receiver: [
    { $: { 'android:name': 'com.appsent.widgetexample.RnwOldWidgetProvider' } },
    { $: { 'android:name': 'com.example.AlarmReceiver' } },
  ],
};
const manifest = { manifest: { application: [appNode] } };
await runAndroidMod('manifest', manifest);
await runAndroidMod('manifest', manifest);
assert.deepEqual(appNode.receiver.map(item => item.$['android:name']), [
  'com.example.AlarmReceiver',
  'com.appsent.widgetexample.RnwClockWidgetProvider',
]);
assert.equal(appNode.receiver[1].$['android:enabled'], '@bool/rnw_widgets_enabled');
assert.equal(appNode.receiver[1].$['android:label'], '@string/' + custom);

// Normal Expo projects already autolink this package.
for (const name of ['settingsGradle', 'appBuildGradle', 'mainApplication']) {
  assert.equal(local.mods.android[name], undefined, name);
}
const template = "    classpath(kotlinVersion ? \"org.jetbrains.kotlin:kotlin-gradle-plugin:$kotlinVersion\" : 'org.jetbrains.kotlin:kotlin-gradle-plugin')";
const gradle = await runAndroidMod('projectBuildGradle', { contents: template, language: 'groovy' });
assert.equal(gradle.contents, template + '\n' + template.replaceAll('kotlin-gradle-plugin', 'kotlin-serialization'));
const manual = withWidget(freshConfig(tmpDir), {
  manageAppleTarget: false, widgets: WIDGETS, androidNativeProjectPath: '../custom/android',
});
const runManual = (name, file) => runAndroidMod(name, file, manual);

for (const language of ['groovy', 'kt']) {
  const settings = await runManual('settingsGradle', { contents: '', language });
  const once = settings.contents;
  assert.ok(once.includes('../custom/android'));
  assert.equal((await runManual('settingsGradle', settings)).contents, once);
  const app = await runManual('appBuildGradle', { contents: 'dependencies { }', language });
  assert.ok(app.contents.includes(language === 'kt' ? 'implementation(project(' : 'implementation project('));
}
for (const [language, contents] of [
  ['kt', 'PackageList(this).packages'],
  ['java', 'List<ReactPackage> packages = new PackageList(this).getPackages();'],
]) {
  const app = await runManual('mainApplication', { contents, language });
  await runManual('mainApplication', app);
  assert.equal(app.contents.match(/RNWidgetReactPackage/g).length, 1);
}
await runAndroidMod('dangerous', {});
const mainDir = path.join(tmpDir, 'android/app/src/main');
assert.equal(readFileSync(path.join(mainDir, 'assets/rnw_fonts/Nunito-Regular.ttf'), 'utf8'), 'test face');
assert.match(readFileSync(path.join(mainDir, 'res/values-fr/rnw_picker.xml'), 'utf8'), /Heure &amp; date/);
const providerXml = readFileSync(path.join(mainDir, 'res/xml/rnw_clock_widget_provider_info.xml'), 'utf8');
assert.match(providerXml, /targetCellWidth="2"/);
assert.match(providerXml, /maxResizeHeight="410dp"/);
assert.ok(existsSync(path.join(tmpDir, 'android/app/src/main/assets/widget.bundle.js')));

// Each Android widget must resolve a distinct picker label (the receiver's
// android:label). Without it every receiver inherits the app label and the
// widgets collapse into a single, indistinguishable entry in the launcher.
const { normalizeOpts } = require('../packages/react-native-widget/plugin/build/withWidget.js');
const resolved = normalizeOpts(
  { widgets: [{ name: 'sample', displayName: 'RN Widget' }, { name: 'logo' }] },
  { ios: { bundleIdentifier: 'com.appsent.widgetexample' }, android: { package: 'com.appsent.widgetexample' } }
);
const [sampleA, logoA] = resolved.androidWidgets;
assert.equal(sampleA.label, 'RN Widget', 'explicit displayName must drive the Android label');
assert.equal(logoA.label, 'RN Logo', 'omitted displayName must default to `RN <Name>`');
assert.equal(
  sampleA.labelStringName,
  'rnw_sample_widget_provider_info_label',
  'Android label must resolve a per-widget strings.xml key'
);
assert.notEqual(
  sampleA.labelStringName,
  logoA.labelStringName,
  'each widget must get a distinct label string resource'
);

// android:previewImage reconciliation — the static preview the API<35 picker
// shows. It must be emitted ONLY when a preview drawable exists (a dangling
// @drawable ref fails aapt), reconciled on every run (not generate-if-missing),
// and leaves unrelated attributes intact.
const { drawableExists, reconcilePreviewImage } = require('../packages/react-native-widget/plugin/build/withWidget.js');
{
  const fxDir = mkdtempSync(path.join(tmpdir(), 'rnw-preview-'));
  const resDir = path.join(fxDir, 'res');
  const xmlDir = path.join(resDir, 'xml');
  mkdirSync(xmlDir, { recursive: true });
  const infoXml = path.join(xmlDir, 'rnw_sample_widget_provider_info.xml');
  const baseXml =
    `<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"\n` +
    `    android:initialLayout = '@layout/rnw_widget_loading'\n` +
    `    android:description="@string/x" />\n`;
  const previewName = 'rnw_sample_widget_provider_info_preview';

  // No drawable yet → drawableExists false, reconcile is a no-op (no dangling ref).
  writeFileSync(infoXml, baseXml);
  assert.equal(drawableExists(resDir, previewName), false, 'no drawable → absent');
  await reconcilePreviewImage(infoXml, previewName, drawableExists(resDir, previewName));
  assert.ok(!readFileSync(infoXml, 'utf8').includes('previewImage'), 'no previewImage without a drawable');

  // Commit a drawable (any density bucket) → detected → previewImage injected
  const drawableDir = path.join(resDir, 'drawable-nodpi');
  mkdirSync(drawableDir, { recursive: true });
  writeFileSync(path.join(drawableDir, `${previewName}.png`), 'PNG');
  assert.equal(drawableExists(resDir, previewName), true, 'committed drawable → present');
  await reconcilePreviewImage(infoXml, previewName, true);
  let patched = readFileSync(infoXml, 'utf8');
  assert.ok(patched.includes(`android:previewImage="@drawable/${previewName}"`), 'previewImage injected');
  assert.ok(patched.includes('android:initialLayout="@layout/rnw_widget_loading"'), 'initialLayout preserved');
  assert.ok(patched.includes('android:description="@string/x"'), 'custom attributes preserved');

  // Idempotent — a second reconcile must not duplicate the attribute.
  await reconcilePreviewImage(infoXml, previewName, true);
  patched = readFileSync(infoXml, 'utf8');
  assert.equal((patched.match(/android:previewImage=/g) || []).length, 1, 'previewImage not duplicated');

  // Drawable removed → stale ref stripped (so aapt never sees a dangling @drawable).
  await reconcilePreviewImage(infoXml, previewName, false);
  assert.ok(!readFileSync(infoXml, 'utf8').includes('previewImage'), 'stale previewImage removed');

  rmSync(fxDir, { recursive: true, force: true });
}

// androidPreviewImage: a durable source image is copied into res/drawable-nodpi
// each prebuild (so it survives `expo prebuild --clean`), then detected + wired.
const { copyAndroidPreviewImage } = require('../packages/react-native-widget/plugin/build/withWidget.js');
{
  const fxDir = mkdtempSync(path.join(tmpdir(), 'rnw-copy-'));
  const projectRoot = path.join(fxDir, 'proj');
  const resRoot = path.join(fxDir, 'android', 'res');
  mkdirSync(path.join(projectRoot, 'widget-previews'), { recursive: true });
  const srcPng = path.join(projectRoot, 'widget-previews', 'sample.png');
  writeFileSync(srcPng, 'PNGDATA');
  const previewName = 'rnw_sample_widget_provider_info_preview';
  const copied = path.join(resRoot, 'drawable-nodpi', `${previewName}.png`);

  // No path → no-op (no copy, no throw).
  copyAndroidPreviewImage(undefined, projectRoot, resRoot, previewName);
  assert.ok(!existsSync(copied), 'undefined path → nothing copied');

  // Project-relative path → copied to res/drawable-nodpi and discoverable.
  copyAndroidPreviewImage('./widget-previews/sample.png', projectRoot, resRoot, previewName);
  assert.ok(existsSync(copied), 'preview image copied into res/drawable-nodpi');
  assert.equal(readFileSync(copied, 'utf8'), 'PNGDATA', 'copied bytes match source');
  assert.ok(drawableExists(resRoot, previewName), 'copied drawable is then detected');

  // Absolute path + extension change (png → webp) must clear the stale .png so
  // aapt never sees two drawables with the same name.
  const srcWebp = path.join(projectRoot, 'widget-previews', 'sample.webp');
  writeFileSync(srcWebp, 'WEBPDATA');
  copyAndroidPreviewImage(srcWebp, projectRoot, resRoot, previewName);
  assert.ok(existsSync(path.join(resRoot, 'drawable-nodpi', `${previewName}.webp`)), 'webp copied');
  assert.ok(!existsSync(copied), 'stale .png cleared on extension change');

  // Missing source → warn + no-op (no throw, no copy).
  copyAndroidPreviewImage('./widget-previews/nope.png', projectRoot, resRoot, 'rnw_x_info_preview');
  assert.ok(!existsSync(path.join(resRoot, 'drawable-nodpi', 'rnw_x_info_preview.png')), 'missing source → no copy');

  rmSync(fxDir, { recursive: true, force: true });
}

// ───────────────────────────────────────────────────────────────────────────
// 2) Idempotency — running again on a fresh config that shares the SAME
//    projectRoot (the way Expo re-runs plugins, and so the on-disk scaffold +
//    app-group dedup are actually exercised) must not throw and must not
//    duplicate the app group on the host entitlements.
// ───────────────────────────────────────────────────────────────────────────
const { config: config2, tmpDir: tmpDir2 } = makeProject();
const rerun1 = withWidget(config2, { nativePodPath: NATIVE_POD_PATH, widgets: WIDGETS });
assert.ok(rerun1.mods.ios && rerun1.mods.android, 'first run registers mods');
// Fresh config object, same projectRoot — re-globs the existing target dir.
const managed = ['index.swift', 'Info.plist', 'PrivacyInfo.xcprivacy', 'expo-target.config.js'].map(name =>
  path.join(tmpDir2, 'targets/widget', name));
const times = () => managed.map(file => statSync(file, { bigint: true }).mtimeNs);
const originalTimes = times();
const rerun2 = withWidget(freshConfig(tmpDir2), { nativePodPath: NATIVE_POD_PATH, widgets: WIDGETS });
assert.ok(rerun2.mods.ios && rerun2.mods.android, 'idempotent re-run still registers mods');

assert.deepEqual(times(), originalTimes);
assert.match(readFileSync(managed[2], 'utf8'), /1C8F\.1/);
withWidget(freshConfig(tmpDir2), {
  iosDeploymentTarget: '18.0',
  iosWidgetBundleIdentifier: 'com.appsent.widgetexample.legacy',
  widgets: [{ name: 'sample', displayName: { fr: 'Demain', en: 'Tomorrow' } }],
});
const target2 = path.dirname(managed[0]);
assert.match(readFileSync(managed[3], 'utf8'), /deploymentTarget: "18.0"/);
assert.match(readFileSync(path.join(target2, 'expo-target.config.js'), 'utf8'), /widgetexample\.legacy/);
assert.match(readFileSync(path.join(target2, 'fr.lproj/RNWidget.strings'), 'utf8'), /Demain/);
assert.match(readFileSync(managed[0], 'utf8'), /NSLocalizedString.*Tomorrow/);
withWidget(freshConfig(tmpDir2), { widgets: WIDGETS });
assert.ok(!existsSync(path.join(target2, 'fr.lproj/RNWidget.strings')));
assert.doesNotMatch(readFileSync(path.join(target2, 'expo-target.config.js'), 'utf8'), /widgetexample\.legacy/);
const groups2 = rerun2.ios?.entitlements?.[APP_GROUPS_KEY] ?? [];
const occurrences = groups2.filter((g) => g === APP_GROUP).length;
assert.equal(occurrences, 1, 'app group must not be duplicated across invocations');

// ───────────────────────────────────────────────────────────────────────────
// 3) Minimal invocation (only the required `widgets`) must also register mods
//    without throwing, on its own temp projectRoot.
// ───────────────────────────────────────────────────────────────────────────
const { config: config3, tmpDir: tmpDir3 } = makeProject();
const outDefault = withWidget({ ...config3, mods: {} }, { widgets: WIDGETS });
assert.ok(outDefault, 'default invocation must return a config');
assert.ok(outDefault.mods.ios, 'default invocation must register iOS mods');
assert.ok(outDefault.mods.android, 'default invocation must register Android mods');

// Upgrade a generated 0.2.1 target without changing its directory, identifier,
// or unrelated app customizations. The module cache must reflect each change.
const legacy = path.join(tmpDir3, 'targets/widget/expo-target.config.js');
writeFileSync(legacy, readFileSync(legacy, 'utf8').replace(/^  displayName: .*\n/m, '') +
  '\nmodule.exports.custom = true;\n');
const update = displayName => withWidget(freshConfig(tmpDir3), {
  widgets: WIDGETS, iosWidgetBundleIdentifier: '.legacy', iosWidgetDisplayName: displayName,
  strictIosTargets: true,
});
for (const value of ['Sweepy', 'Name "with" $&']) {
  update(value);
  const target = require(legacy);
  assert.equal(target.displayName, value);
  assert.equal(target.name, 'widget');
  assert.equal(target.bundleIdentifier, '.legacy');
  assert.equal(target.custom, true);
}

const iosPrebuild = target => target.mods.ios.dangerous({
  ...target, modResults: {},
  modRequest: { projectRoot: tmpDir3, platformProjectRoot: path.join(tmpDir3, 'ios') },
});
writeFileSync(path.join(tmpDir3, 'targets/README.md'), 'not a target');
await iosPrebuild(update('Sweepy'));
const watch = path.join(tmpDir3, 'targets/watch');
mkdirSync(watch);
writeFileSync(path.join(watch, 'marker'), 'preserved');
await assert.rejects(iosPrebuild(update('Sweepy')), /targets[/]watch/);
await iosPrebuild(outDefault);
assert.equal(readFileSync(path.join(watch, 'marker'), 'utf8'), 'preserved');

// After an opt-in bytecode build, both platforms must pick up a JS-only update.
const { stageBundle } = require('../packages/react-native-widget/plugin/build/files.js');
const bundlePath = 'widget/dist/widget.bundle.js';
const hbcPath = path.join(tmpDir, 'widget/dist/widget.hbc');
for (const destination of [targetDir, path.join(tmpDir, 'android/app/src/main/assets')]) {
  writeFileSync(hbcPath, 'compiled');
  stageBundle(tmpDir, bundlePath, destination);
  assert.equal(readFileSync(path.join(destination, 'widget.hbc'), 'utf8'), 'compiled');
  rmSync(hbcPath);
  writeFileSync(path.join(tmpDir, bundlePath), 'fresh source');
  stageBundle(tmpDir, bundlePath, destination);
  assert.equal(readFileSync(path.join(destination, 'widget.bundle.js'), 'utf8'), 'fresh source');
  assert.ok(!existsSync(path.join(destination, 'widget.hbc')));
}

// ── cleanup ──────────────────────────────────────────────────────────────────
for (const dir of [tmpDir, tmpDir2, tmpDir3]) {
  rmSync(dir, { recursive: true, force: true });
}

console.log(
  'plugin contract test: PASS ' +
    '(scaffold written, app group mirrored, apple-targets composed, idempotent)'
);
