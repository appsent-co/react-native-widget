// Tier 2 verification suite:
//   1. Self-contained publishable package + `npm pack` tarball inspection &
//      out-of-repo unpack execution (compiled JS + .d.ts, zero escaping imports,
//      plugin/ios/android/native/host-core/native/vendor/yoga/podspecs included,
//      zero .xcframework blobs).
//   2. Durable `patchHermesInterop` + `minify: true` across unminified, minified,
//      reversed-operand, ES5 getter, pure-ESM, and malformed inputs.
//   3. Widget configuration (`ctx.config` + `family`) end-to-end in bundled
//      headless render, hooks (`useWidgetConfig`, `useWidgetFamily`,
//      `useWidgetContext`), loader (`defineLoader`), and config plugin codegen
//      (iOS `AppIntentConfiguration` + Android `defaultConfig` / `configure`).
//   4. iOS 18 `widgetRenderingMode` props (`accentable`,
//      `widgetAccentedRenderingMode`), Android `OPTION_APPWIDGET_SIZES`
//      (`RemoteViews(sizeMap)`), and file-URI / downsampled image support.
//
// Run: tsx test/tier2-features.test.mjs

import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

import {
  bundleOptions,
  devBundleOptions,
  patchHermesInterop,
} from '../packages/react-native-widget/bundler.mjs';
import { createYogaLayoutFn } from './yogaExecutorNode.mjs';

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkgRoot = resolve(root, 'packages/react-native-widget');

const {
  normalizeOpts,
  resolveIosWidgets,
  renderIosWidgetBundle,
  renderAndroidWidgetProvider,
  reconcileConfigureActivity,
} = require('../packages/react-native-widget/plugin/build/withWidget.js');

let failures = 0;
function check(label, ok, detail = '') {
  if (ok) {
    console.log(`PASS  ${label}`);
  } else {
    failures++;
    console.log(`FAIL  ${label}${detail ? `  (${detail})` : ''}`);
  }
}

function walkFiles(dir, prefix = '') {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(abs, rel));
    } else {
      out.push(rel);
    }
  }
  return out;
}

// ============================================================================
// 1. Self-contained publishable package & tarball unpack verification
// ============================================================================
{
  const pkg = JSON.parse(readFileSync(resolve(pkgRoot, 'package.json'), 'utf8'));
  check('package.json is publishable (private !== true)', pkg.private !== true);
  check('package.json main points to compiled dist/index.js', pkg.main === './dist/index.js');
  check('package.json types points to compiled dist/index.d.ts', pkg.types === './dist/index.d.ts');
  check(
    'package.json exports map compiled JS + .d.ts for ., ./headless, ./app',
    pkg.exports['.']?.default === './dist/index.js' &&
      pkg.exports['.']?.types === './dist/index.d.ts' &&
      pkg.exports['./headless']?.default === './dist/headless.js' &&
      pkg.exports['./headless']?.types === './dist/headless.d.ts' &&
      pkg.exports['./app']?.default === './dist/app.js' &&
      pkg.exports['./app']?.types === './dist/app.d.ts'
  );

  // Pack the actual tarball using `npm pack` into a temp dir, unpack it into a
  // completely isolated directory outside the repo, and verify every artifact.
  const packDir = mkdtempSync(join(tmpdir(), 'rnw-pack-'));
  try {
    const tgzName = execFileSync(
      'npm',
      ['pack', '--ignore-scripts', '--pack-destination', packDir, '--silent'],
      {
        cwd: pkgRoot,
        encoding: 'utf8',
        env: {
          ...process.env,
          HOME: packDir,
          npm_config_cache: join(packDir, '.npm-cache'),
        },
      }
    )
      .trim()
      .split('\n')
      .pop();
    const tgzPath = join(packDir, tgzName);
    check('npm pack produces a .tgz tarball', existsSync(tgzPath), tgzName);

    const unpackDir = join(packDir, 'unpacked');
    execFileSync('mkdir', ['-p', unpackDir]);
    execFileSync('tar', ['-xzf', tgzPath, '-C', unpackDir]);
    const unpackedPkg = join(unpackDir, 'package');
    const files = walkFiles(unpackedPkg);

    const requiredEntries = [
      'dist/index.js',
      'dist/index.d.ts',
      'dist/headless.js',
      'dist/headless.d.ts',
      'dist/app.js',
      'dist/app.d.ts',
      'images.d.ts',
      'app.plugin.js',
      'bundler.mjs',
      'bundler.d.mts',
      'metro.js',
      'metroDevServer.mjs',
      'plugin/app.plugin.js',
      'plugin/build/withWidget.js',
      'plugin/build/android.js',
      'plugin/build/androidLinking.js',
      'plugin/build/files.js',
      'plugin/build/ios.js',
      'plugin/build/options.js',
      'plugin/build/swift.js',
      'plugin/build/withWidget.d.ts',
      'plugin/templates/android-widget/RnwWidgetProvider.kt.tmpl',
      'plugin/templates/ios-widget/expo-target.config.js',
      'ios/Sources/RNWidget/WidgetTreeView.swift',
      'ios/Sources/RNWidget/RNWTimelineProvider.swift',
      'ios/Sources/RNWidgetHost/RNWidgetHermesHost.mm',
      'ios/Sources/RNWidgetHost/include/RNWidgetHermesHost.h',
      'android/build.gradle',
      'android/consumer-rules.pro',
      'android/src/main/AndroidManifest.xml',
      'android/src/main/cpp/CMakeLists.txt',
      'android/src/main/java/com/appsent/widget/BaseWidgetProvider.kt',
      'native/host-core/CMakeLists.txt',
      'native/host-core/include/rnwcore/Dispatcher.h',
      'native/host-core/src/Dispatcher.cpp',
      'native/vendor/yoga/yoga/Yoga.h',
      'RNWidget.podspec',
      'RNWidgetReactCenter.podspec',
    ];
    for (const req of requiredEntries) {
      check(`tarball includes ${req}`, files.includes(req));
    }

    const xcframeworks = files.filter((f) => f.includes('.xcframework'));
    check(
      'tarball contains ZERO .xcframework blobs',
      xcframeworks.length === 0,
      xcframeworks.join(', ')
    );
    const tgzSizeMB = statSync(tgzPath).size / (1024 * 1024);
    check(
      'tarball size is lean (< 5 MB)',
      tgzSizeMB < 5,
      `${tgzSizeMB.toFixed(2)} MB`
    );

    // Verify NO relative require/import in compiled JS, .d.ts, or app.plugin.js
    // escapes the unpacked package root!
    const jsAndDts = files.filter(
      (f) =>
        f === 'app.plugin.js' ||
        f.startsWith('dist/') ||
        f.startsWith('plugin/build/') ||
        f === 'plugin/app.plugin.js'
    );
    const escaping = [];
    const relImportRe = /(?:require\(\s*['"]|from\s+['"]|import\s+['"])(\.\.?\/[^'"]+)['"]/g;
    for (const rel of jsAndDts) {
      const abs = join(unpackedPkg, rel);
      const src = readFileSync(abs, 'utf8');
      let m;
      while ((m = relImportRe.exec(src)) !== null) {
        const target = resolve(dirname(abs), m[1]);
        if (!target.startsWith(unpackedPkg + '/') && target !== unpackedPkg) {
          escaping.push(`${rel} -> ${m[1]}`);
        }
      }
    }
    check(
      'zero relative imports/requires escape the unpacked package root',
      escaping.length === 0,
      escaping.join('; ')
    );

    // Simulate a consumer project outside the repo whose node_modules provides
    // the peer/direct dependencies (@expo/config-plugins, @bacons/apple-targets,
    // react, react-reconciler), and require the unpacked app.plugin.js cleanly.
    symlinkSync(resolve(root, 'node_modules'), join(unpackDir, 'node_modules'), 'dir');
    // Under pnpm, only the package itself has access to its direct dependencies.
    symlinkSync(resolve(pkgRoot, 'node_modules'), join(unpackedPkg, 'node_modules'), 'dir');
    const unpackedPlugin = require(join(unpackedPkg, 'app.plugin.js'));
    check('unpacked app.plugin.js exports config plugin function', typeof unpackedPlugin === 'function');

    // Bundle a widget using the unpacked tarball's own bundler.mjs (where `src/`
    // does NOT exist — only compiled `dist/`!).
    const unpackedBundler = await import(pathToFileURL(join(unpackedPkg, 'bundler.mjs')).href);
    const widgetEntry = join(unpackDir, 'consumer-widget.tsx');
    writeFileSync(
      widgetEntry,
      `
      import { View, Text, useWidgetFamily, useWidgetConfig } from '@appsent-co/react-native-widget';
      import { registerWidget } from '@appsent-co/react-native-widget/headless';
      function Card() {
        const family = useWidgetFamily();
        const cfg = useWidgetConfig<{ city?: string }>();
        return <View><Text>{(family ?? 'none') + ':' + (cfg.city ?? 'SF')}</Text></View>;
      }
      registerWidget(Card, 'card');
      `
    );
    const consumerBuilt = await build(
      unpackedBundler.bundleOptions({
        entry: widgetEntry,
        projectRoot: unpackDir,
        write: false,
      })
    );
    const consumerCode = unpackedBundler.patchHermesInterop(consumerBuilt.outputFiles[0].text);
    const ctx = vm.createContext({
      console: { log() {}, warn() {}, error() {}, info() {} },
      setTimeout,
      clearTimeout,
      __RNW_YOGA_LAYOUT: createYogaLayoutFn(),
    });
    vm.runInContext(consumerCode, ctx);
    const tree = JSON.parse(
      ctx.__RNW_WIDGET_RENDER(
        '{}',
        JSON.stringify({ width: 160, height: 160, widget: 'card', family: 'systemSmall', config: { city: 'Lyon' } }),
        '{}'
      )
    );
    check(
      'unpacked tarball bundler (dist-only, minified) builds & renders widget cleanly',
      tree[0]?.children?.[0]?.children?.[0]?.text === 'systemSmall:Lyon',
      JSON.stringify(tree)
    );
  } finally {
    rmSync(packDir, { recursive: true, force: true });
  }
}

// ============================================================================
// 2. Durable patchHermesInterop + minify: true
// ============================================================================
{
  const prod = bundleOptions({ entry: 'example/widget/index.tsx', projectRoot: root });
  const dev = devBundleOptions({ entry: 'example/widget/index.tsx', projectRoot: root });
  check('production bundleOptions defaults to minify: true', prod.minify === true);
  check('devBundleOptions keeps minify: false', dev.minify === false);

  // Minified synthetic CJS-interop loop (mangled identifiers + && form)
  const minifiedSample =
    'var oy=(u,c,o,m)=>{if(c&&typeof c=="object"||typeof c=="function")for(let v of cy(c))!Go.call(u,v)&&v!==o&&Fi(u,v,{get:()=>c[v],enumerable:!(m=uy(c,v))||m.enumerable});return u};';
  const patchedMin = patchHermesInterop(minifiedSample);
  check(
    'patchHermesInterop rewrites minified mangled __copyProps loop to .forEach',
    patchedMin.includes('cy(c).forEach((v)=>{') && !patchedMin.includes('for(let v of')
  );
  // Prove the patched minified helper actually executes cleanly in JS!
  const helperTestCtx = vm.createContext({});
  vm.runInContext(
    `var cy=Object.getOwnPropertyNames,Go=Object.prototype.hasOwnProperty,Fi=Object.defineProperty,uy=Object.getOwnPropertyDescriptor;` +
      patchedMin +
      `var dst=oy({},{a:1,b:2,c:3});var res=[dst.a,dst.b,dst.c].join(',');`,
    helperTestCtx
  );
  check('patched minified __copyProps executes and preserves distinct lazy getters', helperTestCtx.res === '1,2,3', helperTestCtx.res);

  // Reversed operand order (`key !== except && !hasOwn.call(to, key)`)
  const reversedSample =
    'for (let k of names(src)) if (k !== ex && !has.call(dst, k)) def(dst, k, { get: function() { return src[k]; }, enumerable: !(d = desc(src, k)) || d.enumerable });';
  const patchedRev = patchHermesInterop(reversedSample);
  check(
    'patchHermesInterop handles reversed operands and ES5 function() getter',
    patchedRev.includes('names(src).forEach((k)=>{') && !patchedRev.includes('for (let k of')
  );

  // Braced loop body + ES6 method shorthand `get() { return src[k]; }`
  const bracedMethodSample =
    'var cp=(t,f,e,d)=>{for(let k of g(f)){if(!h.call(t,k)&&k!==e)dp(t,k,{get(){return f[k]},enumerable:!(d=gd(f,k))||d.enumerable})}return t};';
  const patchedBraced = patchHermesInterop(bracedMethodSample);
  check(
    'patchHermesInterop handles braced for-of body and ES6 shorthand get() method',
    patchedBraced.includes('g(f).forEach((k)=>{') &&
      !patchedBraced.includes('for(let k of') &&
      patchedBraced.endsWith('return t};'),
    patchedBraced
  );

  // Pure ESM bundle without CJS interop returns unchanged
  const pureEsm = '(() => { const x = 42; console.log(x); })();';
  check('patchHermesInterop leaves pure-ESM bundle untouched', patchHermesInterop(pureEsm) === pureEsm);

  // Unrecognized for-of/let getter loop throws loudly (never silently no-ops!)
  let threwOnBroken = false;
  try {
    patchHermesInterop(
      'var g=Object.getOwnPropertyNames,d=Object.defineProperty,p=Object.getOwnPropertyDescriptor;for(let k of g(x)){d(y,k,{get:()=>x[k],custom:1})}'
    );
  } catch {
    threwOnBroken = true;
  }
  check('patchHermesInterop throws loudly on unrecognized for-of/let getter loop', threwOnBroken);
}

// ============================================================================
// 3. Widget configuration (ctx.config + family) & iOS 18 accentable props
// ============================================================================
{
  const tmpDir = mkdtempSync(join(root, 'test', 'tmp-tier2-'));
  try {
    const entry = join(tmpDir, 'entry.tsx');
    writeFileSync(
      entry,
      `
      import {
        View,
        Text,
        Image,
        useWidgetContext,
        useWidgetConfig,
        useWidgetFamily,
      } from '@appsent-co/react-native-widget';
      import { registerWidget, defineLoader } from '@appsent-co/react-native-widget/headless';

      const load = defineLoader('cfgLoader', async (ctx) => {
        return {
          loadedCity: ctx.config?.city ?? 'fallback',
          loadedFamily: ctx.family ?? 'none',
          loadedUnits: ctx.config?.metric ? 'C' : 'F',
        };
      });

      function ConfigurableWidget(props: {
        family?: string;
        config?: { city?: string; metric?: boolean };
        data?: { loadedCity: string; loadedFamily: string; loadedUnits: string };
      }) {
        const ctx = useWidgetContext();
        const cfg = useWidgetConfig<{ city?: string; metric?: boolean }>();
        const family = useWidgetFamily();
        return (
          <View style={{ padding: 12, backgroundColor: '#1E293B' }}>
            <Text accentable={true} style={{ color: '#FFFFFF', fontSize: 16 }}>
              {\`propFam=\${props.family ?? 'none'}|hookFam=\${family ?? 'none'}|ctxFam=\${ctx.family ?? 'none'}\`}
            </Text>
            <Text style={{ color: '#94A3B8', fontSize: 12 }}>
              {\`cfg=\${cfg.city ?? 'unset'}|propCfg=\${props.config?.city ?? 'unset'}|data=\${props.data?.loadedCity ?? 'none'}:\${props.data?.loadedFamily ?? 'none'}:\${props.data?.loadedUnits ?? 'none'}\`}
            </Text>
            <Image
              source={{ uri: 'file:///sandbox/avatar.png', width: 64, height: 64, scale: 2 }}
              resizeMode="cover"
              accentable={true}
              widgetAccentedRenderingMode="desaturated"
            />
            <Image
              source="file:///sandbox/bare.png"
              style={{ width: 24, height: 24 }}
            />
          </View>
        );
      }

      registerWidget(ConfigurableWidget, 'configurable', { loader: load });
      `
    );

    const built = await build(bundleOptions({ entry, projectRoot: root, write: false }));
    const code = patchHermesInterop(built.outputFiles[0].text);
    const ctx = vm.createContext({
      console: { log() {}, warn() {}, error() {}, info() {} },
      setTimeout,
      clearTimeout,
      __RNW_YOGA_LAYOUT: createYogaLayoutFn(),
    });
    vm.runInContext(code, ctx);

    // Loader receives ctx.config and ctx.family
    const loadJson = await ctx.__RNW_LOAD(
      'configurable',
      JSON.stringify({
        width: 320,
        height: 160,
        widget: 'configurable',
        family: 'systemMedium',
        config: { city: 'Berlin', metric: true },
        storage: {},
      })
    );
    const loaded = JSON.parse(loadJson);
    check('loader resolves ok with ctx.config and ctx.family', loaded.ok === true, loadJson);
    check(
      'loader received ctx.config.city, ctx.config.metric, and ctx.family',
      loaded.data?.loadedCity === 'Berlin' &&
        loaded.data?.loadedFamily === 'systemMedium' &&
        loaded.data?.loadedUnits === 'C',
      JSON.stringify(loaded.data)
    );

    // Render threads family + config to hooks AND props, and preserves accentable + file:// Image
    const rendered = JSON.parse(
      ctx.__RNW_WIDGET_RENDER(
        '{}',
        JSON.stringify({
          width: 320,
          height: 160,
          widget: 'configurable',
          family: 'systemMedium',
          config: { city: 'Berlin', metric: true },
          colorScheme: 'dark',
        }),
        '{}',
        JSON.stringify(loaded.data)
      )
    );
    const rootNode = rendered[0];
    const line1 = rootNode?.children?.[0];
    const line2 = rootNode?.children?.[1];
    const imgNode = rootNode?.children?.[2];
    const bareImgNode = rootNode?.children?.[3];

    check(
      'family threaded to props.family, useWidgetFamily(), and useWidgetContext().family',
      line1?.children?.[0]?.text === 'propFam=systemMedium|hookFam=systemMedium|ctxFam=systemMedium',
      line1?.children?.[0]?.text
    );
    check(
      'config threaded to useWidgetConfig(), props.config, and loader data',
      line2?.children?.[0]?.text === 'cfg=Berlin|propCfg=Berlin|data=Berlin:systemMedium:C',
      line2?.children?.[0]?.text
    );
    check('Text preserves accentable=true for iOS 18 widgetRenderingMode', line1?.props?.accentable === true);
    check(
      'Image preserves file:// URI, accentable=true, and widgetAccentedRenderingMode="desaturated"',
      imgNode?.props?.source?.uri === 'file:///sandbox/avatar.png' &&
        imgNode?.props?.accentable === true &&
        imgNode?.props?.widgetAccentedRenderingMode === 'desaturated',
      JSON.stringify(imgNode?.props)
    );
    check(
      'Image Yoga layout computes display dp from intrinsic px / scale (64/2 = 32dp)',
      imgNode?.layout?.width === 32 && imgNode?.layout?.height === 32,
      JSON.stringify(imgNode?.layout)
    );
    check(
      'bare-string Image source normalizes to { uri } wire shape with explicit style layout',
      bareImgNode?.props?.source?.uri === 'file:///sandbox/bare.png' &&
        bareImgNode?.layout?.width === 24 &&
        bareImgNode?.layout?.height === 24,
      JSON.stringify({ props: bareImgNode?.props, layout: bareImgNode?.layout })
    );

    // Unconfigured render resets context (no stale family/config leak from prior render)
    const unconfigured = JSON.parse(
      ctx.__RNW_WIDGET_RENDER(
        '{}',
        JSON.stringify({ width: 160, height: 160, widget: 'configurable' }),
        '{}'
      )
    );
    check(
      'omitted family/config clears prior render context (no leak)',
      unconfigured[0]?.children?.[0]?.children?.[0]?.text === 'propFam=none|hookFam=none|ctxFam=none' &&
        unconfigured[0]?.children?.[1]?.children?.[0]?.text === 'cfg=unset|propCfg=unset|data=none:none:none'
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

// ============================================================================
// 4. Config plugin codegen for configurable widgets (iOS AppIntent + Android)
// ============================================================================
{
  const cfg = {
    ios: { bundleIdentifier: 'com.appsent.test' },
    android: { package: 'com.appsent.test' },
  };
  const opts = normalizeOpts(
    {
      widgets: [
        {
          name: 'weather',
          dataDriven: true,
          displayName: 'Weather',
          families: ['systemSmall', 'systemMedium'],
          configParams: [
            { name: 'city', title: 'City', type: 'string', default: 'San Francisco' },
            { name: 'metric', title: 'Metric Units', type: 'boolean', default: true },
            { name: 'refreshHours', title: 'Refresh Hours', type: 'number', default: 2 },
          ],
          androidConfigureActivity: 'com.appsent.test.WeatherConfigureActivity',
        },
        {
          name: 'logo',
          displayName: 'Logo',
        },
      ],
    },
    cfg
  );

  const swift = renderIosWidgetBundle(opts.iosWidgets);
  check('configurable iOS bundle imports AppIntents', swift.includes('import AppIntents'));
  check(
    'configurable iOS widget emits WidgetConfigurationIntent struct with @Parameter properties',
    swift.includes('struct RNWWeatherWidgetConfigIntent: WidgetConfigurationIntent') &&
      swift.includes('@Parameter(title: "City", default: "San Francisco")') &&
      swift.includes('var city: String') &&
      swift.includes('@Parameter(title: "Metric Units", default: true)') &&
      swift.includes('var metric: Bool') &&
      swift.includes('@Parameter(title: "Refresh Hours", default: 2)') &&
      swift.includes('var refreshHours: Double')
  );
  check(
    'configurable iOS widget uses AppIntentConfiguration + RNWAppIntentTimelineProvider',
    swift.includes('AppIntentConfiguration(') &&
      swift.includes('intent: RNWWeatherWidgetConfigIntent.self') &&
      swift.includes('provider: RNWAppIntentTimelineProvider(') &&
      swift.includes('"city": intent.city')
  );
  check(
    'non-configurable sibling widget still uses StaticConfiguration',
    swift.includes('struct RNWLogoWidget: Widget') && swift.includes('StaticConfiguration(')
  );

  // Android provider defaultConfig + configureActivity XML reconciliation
  const ktWeather = renderAndroidWidgetProvider(opts.androidWidgets[0]);
  const ktLogo = renderAndroidWidgetProvider(opts.androidWidgets[1]);
  check(
    'configurable Android provider emits defaultConfig() override',
    ktWeather.includes('override fun defaultConfig(context: Context): String =') &&
      ktWeather.includes('San Francisco')
  );
  check(
    'non-configurable Android provider omits defaultConfig() override',
    !ktLogo.includes('override fun defaultConfig')
  );

  const tmpXmlDir = mkdtempSync(join(tmpdir(), 'rnw-cfg-xml-'));
  try {
    const infoXml = join(tmpXmlDir, 'info.xml');
    writeFileSync(
      infoXml,
      '<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"\n    android:initialLayout="@layout/rnw_widget_loading" />\n'
    );
    await reconcileConfigureActivity(infoXml, 'com.appsent.test.WeatherConfigureActivity');
    const afterAdd = readFileSync(infoXml, 'utf8');
    check(
      'reconcileConfigureActivity stamps android:configure into appwidget-info.xml',
      afterAdd.includes('android:configure="com.appsent.test.WeatherConfigureActivity"')
    );
    await reconcileConfigureActivity(infoXml, undefined);
    const afterRemove = readFileSync(infoXml, 'utf8');
    check(
      'reconcileConfigureActivity removes stale android:configure when omitted',
      !afterRemove.includes('android:configure=')
    );
  } finally {
    rmSync(tmpXmlDir, { recursive: true, force: true });
  }

  // Validation rejects bad configParams (mismatched type, non-finite number, reserved identifiers)
  let badParamThrew = false;
  try {
    resolveIosWidgets([
      { name: 'bad', configParams: [{ name: 'units', title: 'Units', type: 'boolean', default: 'yes' }] },
    ]);
  } catch {
    badParamThrew = true;
  }
  check('configParams validation rejects mismatched default type', badParamThrew);

  let nonFiniteThrew = false;
  try {
    resolveIosWidgets([
      { name: 'badNum', configParams: [{ name: 'ratio', title: 'Ratio', type: 'number', default: Number.NaN }] },
    ]);
  } catch {
    nonFiniteThrew = true;
  }
  check('configParams validation rejects non-finite number default (NaN)', nonFiniteThrew);

  let reservedNameThrew = false;
  try {
    resolveIosWidgets([
      { name: 'badReserved', configParams: [{ name: 'title', title: 'Title', type: 'string' }] },
    ]);
  } catch {
    reservedNameThrew = true;
  }
  check('configParams validation rejects reserved AppIntent/Swift identifier "title"', reservedNameThrew);
}

// ============================================================================
// 5. Native feature wiring assertions (iOS 18 renderingMode, Android responsive
//    sizing, file-URI & downsampled image Binder budget)
// ============================================================================
{
  const iosTreeView = readFileSync(resolve(pkgRoot, 'ios/Sources/RNWidget/WidgetTreeView.swift'), 'utf8');
  const iosDecoder = readFileSync(resolve(pkgRoot, 'ios/Sources/RNWidget/WidgetImageDecoder.swift'), 'utf8');
  const iosTimeline = readFileSync(resolve(pkgRoot, 'ios/Sources/RNWidget/RNWTimelineProvider.swift'), 'utf8');
  const androidProvider = readFileSync(
    resolve(pkgRoot, 'android/src/main/java/com/appsent/widget/BaseWidgetProvider.kt'),
    'utf8'
  );
  const androidImages = readFileSync(
    resolve(pkgRoot, 'android/src/main/java/com/appsent/widget/WidgetImageDecoder.kt'),
    'utf8'
  );
  const responsiveViews = readFileSync(
    resolve(pkgRoot, 'android/src/main/java/com/appsent/widget/ResponsiveWidgets.kt'),
    'utf8'
  );
  const androidRenderer = readFileSync(
    resolve(pkgRoot, 'android/src/main/java/com/appsent/widget/WidgetRenderer.kt'),
    'utf8'
  );

  check(
    'iOS WidgetTreeView adapts to @Environment(\\.widgetRenderingMode)',
    iosTreeView.includes('@Environment(\\.widgetRenderingMode)') &&
      iosTreeView.includes('widgetAccentedRenderingMode') &&
      iosTreeView.includes('widgetAccentable')
  );
  check(
    'iOS RNWWidgetView clears containerBackground in Tinted/Accented/StandBy mode',
    iosTimeline.includes('@Environment(\\.widgetRenderingMode)') &&
      iosTimeline.includes('if widgetRenderingMode == .fullColor')
  );
  check(
    'iOS WidgetTreeView supports sandbox-validated file:// images + ImageIO thumbnail downsampling',
    iosTreeView.includes('WidgetImageDecoder.load(') &&
      iosDecoder.includes('CGImageSourceCreateThumbnailAtIndex') &&
      iosDecoder.includes('validatedLocalFileURL') &&
      iosDecoder.includes('uri.hasPrefix("file://")')
  );
  check(
    'Android BaseWidgetProvider supports OPTION_APPWIDGET_SIZES + RemoteViews(sizeMap) + newOptions LKG fast-path',
    responsiveViews.includes('OPTION_APPWIDGET_SIZES') &&
      responsiveViews.includes('RemoteViews(sizeMap)') &&
      responsiveViews.includes('familyForSizeDp') &&
      androidProvider.includes('buildExactCachedResponsiveViews') &&
      androidProvider.includes('optionsOverride = newOptions')
  );
  check(
    'Android renderer shares a bounded image decoder across the RemoteViews tree',
    androidRenderer.includes('WidgetImageDecoder(context, bitmapBudgetBytes)') &&
      androidImages.includes('validatedSandboxFile') &&
      androidImages.includes('Bitmap.Config.ARGB_8888') &&
      androidImages.includes('enforceBitmapBudget') &&
      androidRenderer.includes('DEFAULT_BITMAP_BUDGET_BYTES')
  );
  const hermesFramework = process.env.RNW_HERMES_XCFRAMEWORK ??
    resolve(root, 'native/vendor/hermes.xcframework');
  if (process.platform === 'darwin' && existsSync(hermesFramework)) {
    execFileSync('bash', [resolve(pkgRoot, 'native/host-core/tests/run.sh')], { stdio: 'inherit' });
  } else {
    console.log('SKIP  Native dispatcher test requires macOS and hermes.xcframework');
  }
}

if (failures > 0) {
  console.error(`\ntier2-features: ${failures} check(s) FAILED`);
  process.exit(1);
} else {
  console.log('\nAll Tier 2 feature & package checks passed ✅');
}
