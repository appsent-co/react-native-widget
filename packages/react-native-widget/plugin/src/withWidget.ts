import { type ConfigPlugin, withDangerousMod, withAndroidManifest, AndroidConfig } from '@expo/config-plugins';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renderTemplate, stageBundle, writeIfMissing } from './files';
import { normalizeOpts, type ResolvedAndroidWidget, type ResolvedOpts, type WithWidgetProps } from './options';
import { withWidgetIOS, xmlEscape } from './ios';

export { raisePodfilePlatform, xmlEscape } from './ios';
export { renderIosWidgetBundle } from './swift';
export {
  normalizeOpts, resolveIosWidgets, type WidgetFamily, type WidgetConfigParam,
  type WidgetSpec, type WithWidgetProps,
} from './options';

const WIDGET_LOADING = 'Loading…';

export function kotlinString(s: string): string {
  let out = '';
  for (const ch of s) {
    switch (ch) {
      case '\\': out += '\\\\'; break;
      case '"': out += '\\"'; break;
      case '$': out += '\\$'; break;
      case '\n': out += '\\n'; break;
      case '\r': out += '\\r'; break;
      case '\t': out += '\\t'; break;
      default: {
        const code = ch.codePointAt(0)!;
        out += code < 0x20 ? `\\u${code.toString(16).padStart(4, '0')}` : ch;
      }
    }
  }
  return `"${out}"`;
}

function withWidgetReceiverAndroid(
  config: Parameters<ConfigPlugin>[0],
  opts: ResolvedOpts
): ReturnType<ConfigPlugin> {
  // INTERNET — the fetch pump runs in the app process.
  config = AndroidConfig.Permissions.withPermissions(config, [
    'android.permission.INTERNET',
  ]);

  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults;
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);

    const wanted = new Set(opts.androidWidgets.map((w) => w.fqcn));
    // Prune plugin-managed receivers no longer in the config (a widget removed
    // from `widgets`), so a deleted widget doesn't linger as a "ghost" in the
    // launcher gallery or dangle at a provider class that may be gone. Scoped to
    // the plugin's `Rnw…WidgetProvider` naming so consumer-declared receivers are
    // never touched. (Any orphaned generated .kt/.xml/strings stay on disk — they
    // are harmless dead files once the receiver is gone; remove them by hand.)
    const MANAGED_RECEIVER = /\.Rnw[A-Za-z0-9_]*WidgetProvider$/;
    const receivers = (app.receiver = (app.receiver ?? []).filter((r) => {
      const name = r.$?.['android:name'];
      return !(typeof name === 'string' && MANAGED_RECEIVER.test(name) && !wanted.has(name));
    }));
    // One <receiver> per widget. An android:label gives each widget a distinct
    // name in the launcher's widget picker; without it every receiver inherits
    // the app label and the widgets are indistinguishable (they collapse into a
    // single app entry).
    for (const widget of opts.androidWidgets) {
      const labelRef = `@string/${widget.labelStringName}`;
      const existing = receivers.find(
        (r) => r.$?.['android:name'] === widget.fqcn
      );
      if (existing) {
        // Idempotent across re-prebuilds, and retrofit the label onto a receiver
        // generated before labels existed. Only fill a missing label so a
        // consumer-declared android:label is never clobbered. (android:label is
        // absent from the manifest attribute typings, so index through a record.)
        const attrs = existing.$ as Record<string, string | undefined> | undefined;
        if (attrs && !attrs['android:label']) {
          attrs['android:label'] = labelRef;
        }
        continue;
      }
      receivers.push({
        $: {
          'android:name': widget.fqcn,
          'android:exported': 'true',
          'android:label': labelRef,
        },
        'intent-filter': [
          {
            action: [
              {
                $: {
                  'android:name': 'android.appwidget.action.APPWIDGET_UPDATE',
                },
              },
            ],
          },
        ],
        'meta-data': [
          {
            $: {
              'android:name': 'android.appwidget.provider',
              'android:resource': `@xml/${widget.infoResource}`,
            },
          },
        ],
      } as (typeof receivers)[number]);
    }
    return cfg;
  });
}

// ---------------------------------------------------------------------------
// Android — generate the provider class + resources (generate-if-missing), merge
// the per-widget description strings, and copy the bundle into src/main/assets.
// ---------------------------------------------------------------------------

/** Merge a `<string name="key">value</string>` item into strings.xml in place. */
function mergeStringResource(
  stringsPath: string,
  name: string,
  value: string
): void {
  const item = `    <string name="${name}">${xmlEscape(value)}</string>`;
  if (fs.existsSync(stringsPath)) {
    const contents = fs.readFileSync(stringsPath, 'utf8');
    // Don't clobber a consumer-defined string of the same name.
    if (new RegExp(`<string\\s+name="${name}"`).test(contents)) return;
    const merged = contents.replace(/<\/resources>/, `${item}\n</resources>`);
    fs.writeFileSync(stringsPath, merged);
    return;
  }
  fs.mkdirSync(path.dirname(stringsPath), { recursive: true });
  fs.writeFileSync(
    stringsPath,
    `<resources>\n${item}\n</resources>\n`
  );
}

/**
 * Does a drawable resource named `name` exist in any `res/drawable*` bucket? The
 * plugin runs at prebuild with NO device, so it can't render previews — but it
 * CAN see a committed preview image and reference it. Checks the common
 * bitmap/xml extensions across every density dir (drawable, -nodpi, -hdpi, …).
 */
export function drawableExists(resRoot: string, name: string): boolean {
  let dirs: string[];
  try {
    dirs = fs.readdirSync(resRoot);
  } catch {
    return false; // no res dir yet (first prebuild) → no drawables
  }
  const exts = ['png', 'webp', 'jpg', 'xml'];
  return dirs
    .filter((d) => d === 'drawable' || d.startsWith('drawable-'))
    .some((d) =>
      exts.some((ext) => fs.existsSync(path.join(resRoot, d, `${name}.${ext}`)))
    );
}

/**
 * Copy a widget's source `androidPreviewImage` into the generated
 * `res/drawable-nodpi/<previewName>.<ext>` so the static picker preview survives
 * `expo prebuild --clean` (the source image lives in the consumer's tree, not the
 * disposable `android/`). No-op when no path is set. Stales are cleared first so a
 * changed extension (png→webp) can't leave two drawables with the same name (an
 * aapt duplicate-resource error). `-nodpi` because the snapshot is pre-rasterized
 * at a fixed size — aapt must not density-scale it.
 */
export function copyAndroidPreviewImage(
  previewImagePath: string | undefined,
  projectRoot: string,
  resRoot: string,
  previewName: string
): void {
  if (!previewImagePath) return;
  const src = path.isAbsolute(previewImagePath)
    ? previewImagePath
    : path.join(projectRoot, previewImagePath);
  if (!fs.existsSync(src)) {
    // eslint-disable-next-line no-console
    console.warn(
      `[react-native-widget] androidPreviewImage not found: ${src} — the widget ` +
        `picker will fall back to the app icon for "${previewName}".`
    );
    return;
  }
  const ext = (path.extname(src).slice(1) || 'png').toLowerCase();
  const drawableDir = path.join(resRoot, 'drawable-nodpi');
  fs.mkdirSync(drawableDir, { recursive: true });
  // Clear any prior copy under a different extension before writing.
  for (const e of ['png', 'webp', 'jpg']) {
    if (e !== ext) {
      const stale = path.join(drawableDir, `${previewName}.${e}`);
      if (fs.existsSync(stale)) fs.rmSync(stale);
    }
  }
  fs.copyFileSync(src, path.join(drawableDir, `${previewName}.${ext}`));
}

/**
 * Reconcile `android:previewImage` on an existing appwidget-info xml so it always
 * matches drawable presence — ADD it (after initialLayout) when the drawable
 * exists, REMOVE a stale ref when it doesn't (a missing @drawable fails aapt).
 * Idempotent: re-running prebuild converges. No-op when the xml is absent.
 *
 * `previewImage` is THE picker preview: the template no longer sets a
 * `previewLayout` (it only ever pointed at the "Loading…" placeholder, which
 * takes precedence over `previewImage` on API 31+ launchers and so would hide the
 * real snapshot). With no `previewLayout`, the committed snapshot shows in the
 * gallery on every pre-35 launcher; on API 35+ the live `setWidgetPreview` push
 * supersedes it; with no snapshot at all the launcher falls back to the app icon.
 *
 * This deliberately bypasses generate-if-missing for THIS attribute: the base xml
 * is written once (consumer edits survive) but previewImage tracks the on-disk
 * drawable on every run — a preview committed AFTER the xml existed would
 * otherwise never be wired up.
 */
export function reconcilePreviewImage(
  infoXmlPath: string,
  drawableName: string,
  present: boolean
): void {
  if (!fs.existsSync(infoXmlPath)) return;
  const before = fs.readFileSync(infoXmlPath, 'utf8');
  // Strip any existing previewImage attribute (handles re-runs + stale refs).
  let xml = before.replace(/\s*android:previewImage="[^"]*"/g, '');
  if (present) {
    // Anchor after initialLayout (a required attr, always present). Function
    // replacer (not a string) so a `$` in drawableName can't be read as a
    // replacement pattern ($1/$&/etc.).
    xml = xml.replace(
      /(android:initialLayout="[^"]*")/,
      (m) => `${m}\n    android:previewImage="@drawable/${drawableName}"`
    );
  }
  if (xml !== before) fs.writeFileSync(infoXmlPath, xml);
}

export function reconcileConfigureActivity(
  infoXmlPath: string,
  configureActivity: string | undefined
): void {
  if (!fs.existsSync(infoXmlPath)) return;
  const before = fs.readFileSync(infoXmlPath, 'utf8');
  let xml = before.replace(/\s*android:configure="[^"]*"/g, '');
  if (configureActivity && configureActivity.trim()) {
    const escaped = xmlEscape(configureActivity.trim());
    xml = xml.replace(
      /(android:initialLayout="[^"]*")/,
      (m) => `${m}\n    android:configure="${escaped}"`
    );
  }
  if (xml !== before) fs.writeFileSync(infoXmlPath, xml);
}

/**
 * Build the per-widget provider .kt template substitutions:
 *   • `<widgetNameArg>`       — `` (default) or `, "weather"` (3rd HermesWidgetHost arg).
 *   • `<rootPropsOverride>`   — `` (default) or a `rootProps()` override carrying the
 *     spec's static props as escaped JSON, so the Android render receives the same
 *     props the iOS provider gets (4-space indented, trailing newline).
 *   • `<dataDrivenOverrides>` — `` (default) or `override fun isDataDriven(): Boolean = true`
 *     so BaseWidgetProvider routes updates through the loader/RefreshWorker path.
 *   • `<widgetNameOverride>`  — `` (unnamed) or `override fun widgetName(): String = ...`
 *     so loader ctx, LKG keys, and `WidgetErrorHandler.onRenderError` always receive
 *     the registered widget name for both static and data-driven providers.
 *   • `<defaultConfigOverride>` — `` or `override fun defaultConfig(context: Context): String = ...`
 *     when `configParams` are declared on the widget spec.
 */
export function providerTemplateValues(widget: ResolvedAndroidWidget): {
  widgetNameArg: string;
  rootPropsOverride: string;
  dataDrivenOverrides: string;
  widgetNameOverride: string;
  defaultConfigOverride: string;
} {
  const widgetNameArg = widget.name ? `, ${kotlinString(widget.name)}` : '';
  // Static props → a rootProps() override (escaped JSON in a Kotlin literal).
  // Skipped for data-driven widgets (the loader supplies data; static props are
  // ignored, mirroring iOS where `.load` wins over `.render(propsJSON:)`) and
  // when props are empty/`{}` (BaseWidgetProvider already returns EMPTY_PROPS).
  const rootPropsOverride =
    !widget.dataDriven && widget.propsJSON && widget.propsJSON !== '{}'
      ? `    override fun rootProps(context: Context): String = ${kotlinString(widget.propsJSON)}\n`
      : '';
  const dataDrivenOverrides = widget.dataDriven
    ? `    override fun isDataDriven(): Boolean = true\n`
    : '';
  const widgetNameOverride = widget.name
    ? `    override fun widgetName(): String = ${kotlinString(widget.name)}\n`
    : '';
  const defaultConfigOverride =
    widget.defaultConfigJSON && widget.defaultConfigJSON !== '{}'
      ? `    override fun defaultConfig(context: Context): String = ${kotlinString(widget.defaultConfigJSON)}\n`
      : '';
  return {
    widgetNameArg,
    rootPropsOverride,
    dataDrivenOverrides,
    widgetNameOverride,
    defaultConfigOverride,
  };
}

/**
 * Render one Android provider `.kt` file from a resolved Android widget.
 * Pure + deterministic so unit tests can assert generated Kotlin directly.
 */
export function renderAndroidWidgetProvider(
  widget: ResolvedAndroidWidget
): string {
  const lastDot = widget.fqcn.lastIndexOf('.');
  const pkg = lastDot === -1 ? '' : widget.fqcn.slice(0, lastDot);
  const {
    widgetNameArg,
    rootPropsOverride,
    dataDrivenOverrides,
    widgetNameOverride,
    defaultConfigOverride,
  } = providerTemplateValues(widget);
  return renderTemplate(
    'android-widget/RnwWidgetProvider.kt.tmpl',
    {
      package: pkg,
      className: widget.className,
      widgetNameArg,
      rootPropsOverride,
      dataDrivenOverrides,
      widgetNameOverride,
      defaultConfigOverride,
    }
  );
}

function withWidgetGeneratedAndroid(
  config: Parameters<ConfigPlugin>[0],
  opts: ResolvedOpts
): ReturnType<ConfigPlugin> {
  return withDangerousMod(config, [
    'android',
    async (cfg) => {
      const appRoot = path.join(cfg.modRequest.platformProjectRoot, 'app');
      const mainRoot = path.join(appRoot, 'src', 'main');

      // Per widget: a provider .kt (generate-if-missing so edits survive), its
      // appwidget-info xml, and a merged description string.
      for (const widget of opts.androidWidgets) {
        // The package is everything before the final `.` of the fqcn (which is
        // `<android.package>.<className>`); its on-disk path mirrors that.
        const lastDot = widget.fqcn.lastIndexOf('.');
        const pkg = lastDot === -1 ? '' : widget.fqcn.slice(0, lastDot);
        const pkgPath = pkg.split('.').join(path.sep);

        // java/<pkgPath>/<className>.kt
        writeIfMissing(
          path.join(mainRoot, 'java', pkgPath, `${widget.className}.kt`),
          renderAndroidWidgetProvider(widget)
        );

        // res/xml/<infoResource>.xml — points at this widget's description string.
        const infoXmlPath = path.join(
          mainRoot,
          'res',
          'xml',
          `${widget.infoResource}.xml`
        );
        writeIfMissing(
          infoXmlPath,
          renderTemplate('android-widget/rnw_widget_info.xml', {
            descriptionResource: widget.descriptionStringName,
          })
        );

        // Static picker preview (the API<35 widget picker shows this; the picker
        // never runs widget code). A consumer's `androidPreviewImage` lives in
        // their SOURCE tree; copy it into the disposable generated res/ each run so
        // the preview survives `expo prebuild --clean`. Then reference
        // @drawable/<infoResource>_preview ONLY when the drawable exists (copied or
        // hand-committed) — a dangling @drawable ref fails aapt. Reconciled on
        // EVERY run (not generate-if-missing). On API 35+ the live
        // setWidgetPreview() push supersedes it.
        const previewName = `${widget.infoResource}_preview`;
        const resRoot = path.join(mainRoot, 'res');
        copyAndroidPreviewImage(
          widget.previewImagePath,
          cfg.modRequest.projectRoot,
          resRoot,
          previewName
        );
        reconcilePreviewImage(
          infoXmlPath,
          previewName,
          drawableExists(resRoot, previewName)
        );
        reconcileConfigureActivity(infoXmlPath, widget.configureActivity);

        // res/values/strings.xml — this widget's picker label + gallery
        // description (merge; don't clobber a consumer-defined string of the
        // same name).
        mergeStringResource(
          path.join(mainRoot, 'res', 'values', 'strings.xml'),
          widget.labelStringName,
          widget.label
        );
        mergeStringResource(
          path.join(mainRoot, 'res', 'values', 'strings.xml'),
          widget.descriptionStringName,
          widget.description
        );
      }

      // Shared, written once: the loading layout + its widget_loading string.
      writeIfMissing(
        path.join(mainRoot, 'res', 'layout', 'rnw_widget_loading.xml'),
        renderTemplate(
          'android-widget/rnw_widget_loading.xml',
          {}
        )
      );
      mergeStringResource(
        path.join(mainRoot, 'res', 'values', 'strings.xml'),
        'widget_loading',
        WIDGET_LOADING
      );

      stageBundle(cfg.modRequest.projectRoot, opts.bundlePath, path.join(mainRoot, 'assets'));
      return cfg;
    },
  ]);
}

// ---------------------------------------------------------------------------
// Android — link the RNWidget native library into the generated app. The
// generated RnwWidgetProvider.kt references BaseWidgetProvider / HermesWidgetHost
// from the `com.appsent.widget` library, and App.tsx's push API needs the
// ReactWidgetCenter TurboModule registered — neither is autolinkable while the
// native module lives at the monorepo root, so we wire it in by hand. Mirrors the
// iOS Podfile attach (withWidgetMainAppPodIOS). Best-effort + idempotent:
//   1. settings.gradle: include ':react-native-widget' + point its projectDir.
//   2. app/build.gradle: implementation project(':react-native-widget').
//   3. MainApplication.kt/.java: register RNWidgetReactPackage in getPackages().
// Skipped entirely when androidNativeProjectPath is empty.
// ---------------------------------------------------------------------------
const ANDROID_GRADLE_PROJECT = ':react-native-widget';
const ANDROID_PACKAGE_FQN = 'com.appsent.widget.RNWidgetReactPackage';

/**
 * Inject `org.jetbrains.kotlin:kotlin-serialization` next to the existing
 * `kotlin-gradle-plugin` classpath entry in root `build.gradle(.kts)`.
 * Preserves any explicit version suffix (e.g. `:$kotlinVersion` or `:2.1.20`
 * across Expo 55–58 / RN 0.83–0.88 templates). Idempotent.
 */
export function patchRootGradleKotlinSerialization(
  contents: string,
  isKts: boolean
): string {
  if (contents.includes('kotlin-serialization')) return contents;
  const re =
    /([ \t]*)classpath(\s*\(\s*|\s+)(['"])org\.jetbrains\.kotlin:kotlin-gradle-plugin(:[^'"]*)?\3(\s*\))?/;
  return contents.replace(
    re,
    (full, indent: string, open: string, quote: string, versionSuffix?: string, close?: string) => {
      const suffix = versionSuffix ?? '';
      const q = isKts ? '"' : quote;
      const hasParens = open.includes('(') && Boolean(close);
      const cp = hasParens || isKts
        ? `${indent}classpath(${q}org.jetbrains.kotlin:kotlin-serialization${suffix}${q})`
        : `${indent}classpath ${q}org.jetbrains.kotlin:kotlin-serialization${suffix}${q}`;
      return `${full}\n${cp}`;
    }
  );
}

function firstExisting(paths: string[]): string | undefined {
  return paths.find((p) => fs.existsSync(p));
}

function withWidgetMainAppAndroid(
  config: Parameters<ConfigPlugin>[0],
  opts: ResolvedOpts
): ReturnType<ConfigPlugin> {
  return withDangerousMod(config, [
    'android',
    async (cfg) => {
      const androidRoot = cfg.modRequest.platformProjectRoot; // <proj>/android

      // 0. root build.gradle(.kts) — the :react-native-widget library applies the
      //    kotlin-serialization plugin (its WidgetNode model uses
      //    kotlinx.serialization), which isn't on the app's buildscript classpath
      //    by default. Add it next to the kotlin-gradle-plugin classpath (same
      //    group → same managed version). Idempotent.
      const rootBuild = firstExisting([
        path.join(androidRoot, 'build.gradle.kts'),
        path.join(androidRoot, 'build.gradle'),
      ]);
      if (rootBuild) {
        const g = fs.readFileSync(rootBuild, 'utf8');
        const patched = patchRootGradleKotlinSerialization(g, rootBuild.endsWith('.kts'));
        if (patched !== g) fs.writeFileSync(rootBuild, patched);
      }

      // 1. settings.gradle(.kts) — include the native library module.
      const settings = firstExisting([
        path.join(androidRoot, 'settings.gradle.kts'),
        path.join(androidRoot, 'settings.gradle'),
      ]);
      if (settings) {
        const s = fs.readFileSync(settings, 'utf8');
        if (!s.includes(ANDROID_GRADLE_PROJECT)) {
          const kts = settings.endsWith('.kts');
          const include = kts
            ? `\ninclude("${ANDROID_GRADLE_PROJECT}")\nproject("${ANDROID_GRADLE_PROJECT}").projectDir = File(rootProject.projectDir, "${opts.androidNativeProjectPath}")\n`
            : `\ninclude '${ANDROID_GRADLE_PROJECT}'\nproject('${ANDROID_GRADLE_PROJECT}').projectDir = new File(rootProject.projectDir, '${opts.androidNativeProjectPath}')\n`;
          fs.writeFileSync(settings, s + include);
        }
      }

      // 2. app/build.gradle(.kts) — add the implementation dependency.
      const appBuild = firstExisting([
        path.join(androidRoot, 'app', 'build.gradle.kts'),
        path.join(androidRoot, 'app', 'build.gradle'),
      ]);
      if (appBuild) {
        const b = fs.readFileSync(appBuild, 'utf8');
        if (!b.includes(ANDROID_GRADLE_PROJECT)) {
          const kts = appBuild.endsWith('.kts');
          const dep = kts
            ? `    implementation(project("${ANDROID_GRADLE_PROJECT}"))`
            : `    implementation project('${ANDROID_GRADLE_PROJECT}')`;
          // Insert at the top of the first dependencies { } block.
          const patched = b.replace(/dependencies\s*\{/, (m) => `${m}\n${dep}`);
          fs.writeFileSync(appBuild, patched);
        }
      }

      // 3. MainApplication — register RNWidgetReactPackage (fully-qualified so no
      //    import edit is needed) right where PackageList is built.
      const pkgPath = (cfg.android?.package ?? '').split('.').join(path.sep);
      const mainApp = firstExisting([
        path.join(androidRoot, 'app', 'src', 'main', 'java', pkgPath, 'MainApplication.kt'),
        path.join(androidRoot, 'app', 'src', 'main', 'java', pkgPath, 'MainApplication.java'),
      ]);
      if (mainApp) {
        const m = fs.readFileSync(mainApp, 'utf8');
        if (!m.includes(ANDROID_PACKAGE_FQN)) {
          let patched = m;
          if (mainApp.endsWith('.kt')) {
            // Kotlin: PackageList(this).packages -> .apply { add(RNWidgetReactPackage()) }
            patched = m.replace(
              /PackageList\(this\)\.packages\b/,
              (mm) => `${mm}.apply { add(${ANDROID_PACKAGE_FQN}()) }`
            );
          } else {
            // Java: new PackageList(this).getPackages(); -> add after it.
            patched = m.replace(
              /(new PackageList\(this\)\.getPackages\(\);)/,
              `$1\n          packages.add(new ${ANDROID_PACKAGE_FQN}());`
            );
          }
          if (patched !== m) fs.writeFileSync(mainApp, patched);
        }
      }

      return cfg;
    },
  ]);
}

function withWidgetAndroid(
  config: Parameters<ConfigPlugin>[0],
  opts: ResolvedOpts
): ReturnType<ConfigPlugin> {
  config = withWidgetReceiverAndroid(config, opts);
  config = withWidgetGeneratedAndroid(config, opts);
  // Link the native library so the generated provider compiles + the push module
  // registers. Skipped when the consumer opts out via an empty path.
  if (opts.androidNativeProjectPath) {
    config = withWidgetMainAppAndroid(config, opts);
  }
  return config;
}

const withWidget: ConfigPlugin<WithWidgetProps | void> = (config, props) => {
  const opts = normalizeOpts(props ?? undefined, config);
  config = withWidgetIOS(config, opts);
  return withWidgetAndroid(config, opts);
};

export default withWidget;
