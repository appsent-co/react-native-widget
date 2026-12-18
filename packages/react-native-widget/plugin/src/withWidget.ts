// Expo config plugin for @appsent-co/react-native-widget.
//
// A single plugin entry that wires the library's native pieces into an Expo
// app's generated iOS + Android projects during `expo prebuild`. It composes
// `@bacons/apple-targets` *internally* to create the iOS WidgetKit extension —
// the consumer lists only this plugin, not apple-targets.
//
//   iOS
//     • App Group entitlement on the host app (mutating config.ios.entitlements
//       so Expo writes the host entitlement AND apple-targets mirrors it onto the
//       widget target — the widget + app share a UserDefaults suite; see
//       ios/Sources/RNWidget/RNWidgetStorage.swift). A withEntitlementsPlist pass
//       backs it up for safety.
//     • a scaffolded `targets/<name>/` (expo-target.config.js · index.swift ·
//       pods.rb), written generate-if-missing so a consumer can customize the
//       Swift. apple-targets turns this dir into a synchronized Xcode 16 group and
//       attaches the RNWidget pod (renderer + embedded Hermes xcframework).
//     • the freshly-built widget bundle copied into the synchronized target dir.
//     • the RNWidget pod attached to the MAIN app target too (Podfile mod), so the
//       ReactWidgetCenter push module compiles in the app process.
//
//   Android
//     • INTERNET permission (the data-loader fetch pump runs in-process).
//     • one AppWidgetProvider <receiver> per widget in AndroidManifest.xml.
//     • per widget (each entry of the required `widgets` option): a generated
//       provider .kt + appwidget-info xml + a description string, generate-if-
//       missing; plus a shared loading layout + bundle copy.
//     • the widget JS bundle copied into android/app/src/main/assets.
//
// Standard @expo/config-plugins patterns are used throughout:
// withEntitlementsPlist / withDangerousMod (iOS), withAndroidManifest /
// withPermissions / withDangerousMod (Android).
import {
  type ConfigPlugin,
  withDangerousMod,
  withEntitlementsPlist,
  withInfoPlist,
  withAndroidManifest,
  AndroidConfig,
} from '@expo/config-plugins';
import * as fs from 'fs';
import * as path from 'path';

/** An iOS WidgetKit family a widget supports (the home-screen + lock-screen
 *  cases). Validated at plugin-eval time so a typo fails fast, not at Xcode build. */
export type WidgetFamily =
  | 'systemSmall'
  | 'systemMedium'
  | 'systemLarge'
  | 'systemExtraLarge'
  | 'accessoryCircular'
  | 'accessoryRectangular'
  | 'accessoryInline';

/** One user-editable configuration parameter for a configurable widget.
 *  Exposed in JS via `ctx.config[name]` (loaders), `useWidgetConfig()[name]`,
 *  and `props.config[name]`. On iOS 17+, generates a `WidgetConfigurationIntent`
 *  with `@Parameter` so users can long-press -> "Edit Widget". On Android,
 *  emits default config on the provider and merges with per-instance saved config. */
export type WidgetConfigParam = {
  /** Valid identifier key exposed in `ctx.config[name]`. */
  name: string;
  /** User-visible label in the iOS "Edit Widget" sheet. */
  title: string;
  /** Primitive parameter type. Defaults to `'string'`. */
  type?: 'string' | 'boolean' | 'number';
  /** Default value used before the user customizes the widget. */
  default?: string | boolean | number;
};

/**
 * One home-screen widget, declared ONCE and generated onto BOTH platforms — the
 * single source of truth that replaces hand-editing `targets/<name>/index.swift`
 * (iOS) and the Android receivers. `name` is REQUIRED and must match the
 * `registerWidget(Component, name)` call in the JS bundle; it must be unique
 * across widgets. Identity (iOS WidgetKit `kind` / Android provider class) is
 * derived from `name` and must stay stable once shipped; override via `iosKind` /
 * `androidClassName` if you must.
 */
export type WidgetSpec = {
  /** Registered widget name — REQUIRED and UNIQUE. Must match the
   *  `registerWidget(Component, name)` call in your JS bundle. Drives the iOS
   *  `RNWTimelineProvider(widgetName:)`, the Android loader ctx / host arg, and
   *  the derived identities (kind / provider class). */
  name: string;
  /** Gallery title (iOS `configurationDisplayName` / Android label). Defaults to
   *  `RN <Name>`. */
  displayName?: string;
  /** Gallery description shown in the widget picker (both platforms). */
  description?: string;
  /** Data-driven: run the widget's loader/fetch (iOS `.load` / Android
   *  `loadAndRender`) instead of a synchronous static render. */
  dataDriven?: boolean;
  /** Static-render props passed to the widget (serialized to the iOS provider's
   *  `propsJSON`). Ignored when `dataDriven`. */
  props?: Record<string, unknown>;
  /** User-configurable parameters (`ctx.config`). When non-empty, iOS emits an
   *  `AppIntentConfiguration` (`WidgetConfigurationIntent`) and Android emits
   *  `defaultConfig()` merged with per-instance `WidgetStorage.loadWidgetConfig`. */
  configParams?: WidgetConfigParam[];
  /** Optional Android configuration Activity FQCN (or `.RelativeName`) wired
   *  into `android:configure="..."` in the widget's `appwidget-info.xml`. */
  androidConfigureActivity?: string;
  /** iOS supported widget families. Defaults to `['systemMedium']`. */
  families?: WidgetFamily[];
  /** Override the iOS WidgetKit `kind` / generated struct name. Derived as
   *  `RNW<Name>Widget` otherwise. */
  iosKind?: string;
  /** Override the Android provider class simple name. Derived as
   *  `Rnw<Name>WidgetProvider` otherwise. */
  androidClassName?: string;
  /** Override the Android appwidget-provider xml resource name. Derived as
   *  `<class_snake>_info` otherwise. */
  androidInfoResource?: string;
  /** Path (absolute or project-relative) to a static PNG/WebP shown as this
   *  widget's ANDROID picker preview (`android:previewImage`). Copied into the
   *  generated `res/drawable-nodpi/<infoResource>_preview.<ext>` on every
   *  prebuild — so the preview lives in your source tree and survives
   *  `expo prebuild --clean` (the generated `android/` is disposable). The
   *  launcher shows it on pre-API-35 launchers; API 35+ uses the live
   *  `setWidgetPreview` push instead. iOS renders its gallery preview live, so
   *  this is Android-only. */
  androidPreviewImage?: string;
};

/** Options for the @appsent-co/react-native-widget config plugin. */
export type WithWidgetProps = {
  /**
   * The widgets to generate, declared once and emitted onto BOTH platforms (the
   * iOS WidgetBundle in `targets/<name>/index.swift` AND the Android
   * receivers/providers). The single source of truth — keep it in sync with the
   * `registerWidget(...)` calls in your JS bundle. REQUIRED: list at least one
   * widget, each with a unique `name`.
   */
  widgets?: WidgetSpec[];
  /**
   * App Group identifier shared by the app and the widget extension. Defaults
   * to `group.<ios.bundleIdentifier>`. Both the host app and the widget target
   * must carry it for the shared UserDefaults suite to resolve.
   */
  appGroup?: string;
  /**
   * Directory/target name under `targets/` for the iOS widget extension created
   * by `@bacons/apple-targets`. The scaffold is written to `targets/<name>/` and
   * the widget bundle is copied there. Defaults to `"widget"`.
   */
  iosWidgetTargetName?: string;
  /**
   * `configurationDisplayName` for the generated widget target (the name shown in
   * Xcode and the WidgetKit gallery). Defaults to `"RN Widget"`.
   */
  iosWidgetDisplayName?: string;
  /**
   * iOS deployment target for the widget extension. Defaults to `"17.0"` (the
   * RNWidget pod's minimum).
   */
  iosDeploymentTarget?: string;
  /**
   * Absolute or project-relative path to the prebuilt widget bundle to embed
   * (the esbuild output). Defaults to `widget/dist/widget.bundle.js` under the
   * project root.
   */
  bundlePath?: string;
  /**
   * `:path` for the `RNWidget` pod, relative to the generated `ios/` directory.
   * Defaults to `../node_modules/@appsent-co/react-native-widget`. The in-repo
   * example overrides this to `../../` because the podspec currently lives at the
   * monorepo root.
   */
  nativePodPath?: string;
  /**
   * When `false`, skip the iOS apple-targets integration entirely (no scaffold,
   * no apple-targets composition, no iOS bundle/Podfile mods). Android is always
   * handled. Defaults to `true`.
   */
  manageAppleTarget?: boolean;
  /**
   * Path to the RNWidget Android library Gradle module, relative to the
   * generated `android/` directory. The plugin `include`s it as
   * `:react-native-widget` so the generated provider (BaseWidgetProvider /
   * HermesWidgetHost) compiles and the ReactWidgetCenter TurboModule is
   * registered. Defaults to
   * `../node_modules/@appsent-co/react-native-widget/android`; the in-repo
   * example overrides this to `../../android` (the native module currently lives
   * at the monorepo root). Set to `null`/empty to skip Android native linking
   * (e.g. when you autolink it another way).
   */
  androidNativeProjectPath?: string;
};

const BUNDLE_FILE_NAME = 'widget.bundle.js';
/**
 * Precompiled Hermes bytecode for the bundle. Built alongside
 * `widget.bundle.js` (a sibling in the same dir) and embedded next to it on both
 * platforms; the native resolvers prefer `widget.hbc` and fall back to the `.js`
 * when it's absent.
 */
const HBC_FILE_NAME = 'widget.hbc';

/** Default gallery description for a generated Android widget. */
const WIDGET_DESCRIPTION = 'React-rendered widget';
/** The shared loading-layout placeholder string. */
const WIDGET_LOADING = 'Loading…';

/**
 * One fully-resolved Android widget: a `<receiver>` + generated provider .kt +
 * appwidget-info xml + a label + a description string. `fqcn` is the manifest
 * android:name; `descriptionStringName` is the strings.xml key the info xml
 * references; `labelStringName` is the strings.xml key the receiver's
 * android:label references (the per-widget name shown in the launcher's widget
 * picker — without it every receiver inherits the app label and the widgets are
 * indistinguishable).
 */
type ResolvedAndroidWidget = {
  /** Provider class simple name (the .kt filename + class name). */
  className: string;
  /** Fully-qualified provider class, `<android.package>.<className>`. */
  fqcn: string;
  /** Registered widget name (matches registerWidget + the JS render lookup). */
  name: string;
  /** Data-driven widgets run the loader/fetch instead of a static render. */
  dataDriven: boolean;
  /** JSON string for the static-render rootProps ("{}" when none). Mirrors the
   *  iOS ResolvedIosWidget.propsJSON — one source of truth across platforms.
   *  Ignored when `dataDriven` (the loader supplies data instead). */
  propsJSON: string;
  /** appwidget-provider xml resource name (`@xml/<infoResource>`). */
  infoResource: string;
  /** strings.xml key for this widget's gallery description. */
  descriptionStringName: string;
  /** The gallery description text. */
  description: string;
  /** strings.xml key for this widget's picker label (the receiver android:label). */
  labelStringName: string;
  /** The picker label text (the spec's displayName). */
  label: string;
  /** Optional source path (absolute or project-relative) of a static picker
   *  preview image, copied into res/drawable-nodpi each prebuild. Undefined when
   *  the widget declares no `androidPreviewImage`. */
  previewImagePath?: string;
  /** Default configuration JSON (`"{}"` when none) derived from `configParams`. */
  defaultConfigJSON?: string;
  /** Optional Android configuration Activity name for `android:configure`. */
  configureActivity?: string;
};

type ResolvedConfigParam = {
  name: string;
  title: string;
  type: 'string' | 'boolean' | 'number';
  defaultValue: string | boolean | number;
};

/**
 * One fully-resolved iOS widget: a WidgetKit `Widget` struct in the generated
 * `index.swift`. `kind` is also the struct name (so it is unique + stable).
 */
type ResolvedIosWidget = {
  /** WidgetKit `kind` AND generated struct name (e.g. `RNWWeatherWidget`). */
  kind: string;
  /** Registered widget name passed to `RNWTimelineProvider(widgetName:)`. */
  widgetName: string;
  /** Data-driven widgets render via `.load` (run the loader); else `.render`. */
  dataDriven: boolean;
  /** `configurationDisplayName`. */
  displayName: string;
  /** `.description(...)`. */
  description: string;
  /** Supported WidgetKit families (≥1). */
  families: WidgetFamily[];
  /** JSON string for the static-render `propsJSON` ("{}" when none). */
  propsJSON: string;
  /** Optional user-configurable AppIntent parameters (`ctx.config`). */
  configParams?: ResolvedConfigParam[];
};

/** Resolved, fully-defaulted plugin options. */
type ResolvedOpts = {
  appGroup: string;
  iosWidgetTargetName: string;
  iosWidgetDisplayName: string;
  iosDeploymentTarget: string;
  bundlePath: string;
  nativePodPath: string;
  manageAppleTarget: boolean;
  /** The Android widgets to emit (one per `widgets` entry; always ≥1). */
  androidWidgets: ResolvedAndroidWidget[];
  /** The iOS widgets to emit (the generated WidgetBundle). Always ≥1. Same
   *  source list as `androidWidgets` — single source of truth. */
  iosWidgets: ResolvedIosWidget[];
  androidNativeProjectPath: string;
};

// The apple-targets plugin entry is untyped JS; require it loosely so the strict
// `plugin/tsconfig.json` build still passes. We invoke it as `withApple(config)`
// (its `withTargetsDir` reads `config._internal.projectRoot` to glob targets).
// eslint-disable-next-line @typescript-eslint/no-var-requires
const withApple = require('@bacons/apple-targets/app.plugin') as ConfigPlugin;

/** lowerCamel/PascalCase → snake_case (`RnwWeatherWidget` → `rnw_weather_widget`). */
function snake(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();
}

/** Capitalize the first char + any char after a separator. Widget names are
 *  simple identifiers (`weather` → `Weather`, `my-widget` → `MyWidget`). */
function pascal(name: string): string {
  return name.replace(/(^|[-_\s]+)([a-zA-Z0-9])/g, (_m, _s, c: string) => c.toUpperCase());
}

/** A valid Swift/Kotlin type identifier. */
const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Fail fast (at plugin-eval, not Xcode/Gradle build) when a widget name derives
 *  an identifier that won't compile — e.g. a trailing hyphen (`my-widget-` →
 *  `RNWMyWidget-Widget`) or stray punctuation. */
function assertIdentifier(id: string, label: string, widgetName?: string): void {
  if (!IDENTIFIER_RE.test(id)) {
    throw new Error(
      `[react-native-widget] widget name ${JSON.stringify(widgetName ?? '(default)')} ` +
        `produces an invalid ${label} "${id}". Use an alphanumeric name (internal ` +
        `hyphens/underscores allowed), e.g. "my-widget".`
    );
  }
}

/** Generic per-widget iOS gallery description fallback. */
const IOS_DEFAULT_DESCRIPTION =
  'A React-rendered home-screen widget (Hermes + Yoga + SwiftUI).';
/** Valid WidgetKit families (validated at eval time so a typo fails fast). */
const VALID_FAMILIES: ReadonlySet<string> = new Set<WidgetFamily>([
  'systemSmall',
  'systemMedium',
  'systemLarge',
  'systemExtraLarge',
  'accessoryCircular',
  'accessoryRectangular',
  'accessoryInline',
]);

/**
 * Validate + return the declared widgets. `widgets` is REQUIRED and non-empty,
 * and every widget needs a unique, non-empty `name` (the join key to
 * `registerWidget(Component, name)` and the native render lookup). Throws a
 * clear, name-centric error at plugin-eval time.
 */
function resolveWidgetSpecs(p: WithWidgetProps): WidgetSpec[] {
  const widgets = p.widgets;
  if (!widgets || widgets.length === 0) {
    throw new Error(
      '[react-native-widget] the `widgets` option is required: list at least one ' +
        'widget, e.g. widgets: [{ name: "weather" }]. Each entry maps to a ' +
        'registerWidget(Component, name) call in your JS bundle.'
    );
  }
  const seen = new Set<string>();
  for (const spec of widgets) {
    const name = spec.name?.trim();
    if (!name) {
      throw new Error(
        '[react-native-widget] every widget needs a non-empty `name` (it maps to ' +
          'registerWidget(Component, name) and selects which component renders).'
      );
    }
    if (seen.has(name)) {
      throw new Error(
        `[react-native-widget] two widgets share the name "${name}" — widget names ` +
          `must be unique (each maps to one registerWidget(Component, name)).`
      );
    }
    seen.add(name);
  }
  return widgets;
}

/** Derive the Android provider class simple name for a spec (override-aware). */
function androidClassNameFor(spec: WidgetSpec): string {
  return spec.androidClassName ?? `Rnw${pascal(spec.name)}WidgetProvider`;
}

/** Reserved Swift/Kotlin keywords and AppIntent/WidgetConfigurationIntent
 *  member names that would fail compilation if emitted as `@Parameter var <name>`. */
const RESERVED_CONFIG_PARAM_NAMES: ReadonlySet<string> = new Set([
  'title',
  'description',
  'parameterSummary',
  'isDiscoverable',
  'openAppWhenRun',
  'authenticationPolicy',
  'default',
  'class',
  'struct',
  'enum',
  'func',
  'fun',
  'var',
  'val',
  'let',
  'in',
  'is',
  'as',
  'for',
  'if',
  'else',
  'when',
  'switch',
  'case',
  'return',
  'repeat',
  'while',
  'where',
  'self',
  'Self',
  'super',
  'true',
  'false',
  'nil',
  'null',
  'init',
  'import',
  'protocol',
  'extension',
  'object',
  'package',
  'static',
  'public',
  'private',
  'internal',
  'fileprivate',
  'open',
  'override',
]);

/** Validate and normalize a widget's `configParams`. */
function resolveConfigParams(spec: WidgetSpec): ResolvedConfigParam[] {
  const raw = spec.configParams;
  if (!raw || raw.length === 0) return [];
  const seen = new Set<string>();
  return raw.map((param) => {
    const name = param.name?.trim() ?? '';
    assertIdentifier(name, 'configParam name', spec.name);
    if (RESERVED_CONFIG_PARAM_NAMES.has(name)) {
      throw new Error(
        `[react-native-widget] configParam "${name}" on widget "${spec.name}" is a reserved Swift/Kotlin or AppIntent identifier. Choose a different name.`
      );
    }
    if (seen.has(name)) {
      throw new Error(
        `[react-native-widget] widget "${spec.name}" declares duplicate configParam "${name}".`
      );
    }
    seen.add(name);
    const title = param.title?.trim() ?? '';
    if (!title) {
      throw new Error(
        `[react-native-widget] configParam "${name}" on widget "${spec.name}" needs a non-empty title.`
      );
    }
    const type = param.type ?? 'string';
    if (type !== 'string' && type !== 'boolean' && type !== 'number') {
      throw new Error(
        `[react-native-widget] configParam "${name}" on widget "${spec.name}" has invalid type "${String(type)}".`
      );
    }
    let defaultValue: string | boolean | number;
    if (param.default !== undefined) {
      if (typeof param.default !== type) {
        throw new Error(
          `[react-native-widget] configParam "${name}" on widget "${spec.name}" default must be a ${type}.`
        );
      }
      if (type === 'number' && !Number.isFinite(param.default as number)) {
        throw new Error(
          `[react-native-widget] configParam "${name}" on widget "${spec.name}" default must be a finite number.`
        );
      }
      defaultValue = param.default;
    } else {
      defaultValue = type === 'boolean' ? false : type === 'number' ? 0 : '';
    }
    return { name, title, type, defaultValue };
  });
}

function defaultConfigJsonFor(params: ResolvedConfigParam[]): string {
  if (params.length === 0) return '{}';
  const obj: Record<string, string | boolean | number> = {};
  for (const p of params) {
    obj[p.name] = p.defaultValue;
  }
  return JSON.stringify(obj);
}

/**
 * Resolve the specs to Android widgets. Each resolves to
 * `fqcn = <android.package>.<className>`,
 * `infoResource = spec.androidInfoResource ?? <className_snake>_info`, and
 * `descriptionStringName = <infoResource>_description`.
 */
function resolveAndroidWidgets(
  specs: WidgetSpec[],
  androidPkg: string
): ResolvedAndroidWidget[] {
  return specs.map((spec) => {
    const className = androidClassNameFor(spec);
    assertIdentifier(className, 'Android provider class', spec.name);
    const infoResource = spec.androidInfoResource ?? `${snake(className)}_info`;
    const configParams = resolveConfigParams(spec);
    return {
      className,
      fqcn: `${androidPkg}.${className}`,
      name: spec.name,
      dataDriven: spec.dataDriven === true,
      propsJSON: JSON.stringify(spec.props ?? {}),
      infoResource,
      descriptionStringName: `${infoResource}_description`,
      description: spec.description ?? WIDGET_DESCRIPTION,
      labelStringName: `${infoResource}_label`,
      // Same default as the iOS displayName (resolveIosWidgets) — one source of
      // truth across platforms, so a widget reads identically in both pickers.
      label: spec.displayName ?? `RN ${pascal(spec.name)}`,
      previewImagePath: spec.androidPreviewImage,
      defaultConfigJSON: defaultConfigJsonFor(configParams),
      configureActivity: spec.androidConfigureActivity,
    };
  });
}

/** Resolve the specs to iOS widgets (the generated WidgetBundle). Throws on a
 *  duplicate derived `kind` or an invalid family — fail fast at eval time. */
export function resolveIosWidgets(specs: WidgetSpec[]): ResolvedIosWidget[] {
  const seen = new Set<string>();
  return specs.map((spec) => {
    const kind = spec.iosKind ?? `RNW${pascal(spec.name)}Widget`;
    assertIdentifier(kind, 'iOS widget kind', spec.name);
    // Safety net: distinct names normally yield distinct kinds, but explicit
    // `iosKind` overrides could still collide.
    if (seen.has(kind)) {
      throw new Error(
        `[react-native-widget] duplicate iOS widget kind "${kind}" — two widgets ` +
          `derive the same kind. Give them distinct names or set an explicit iosKind.`
      );
    }
    seen.add(kind);
    const families = spec.families ?? ['systemMedium'];
    for (const f of families) {
      if (!VALID_FAMILIES.has(f)) {
        throw new Error(
          `[react-native-widget] invalid iOS widget family "${f}" for widget ` +
            `"${spec.name}". Valid: ${[...VALID_FAMILIES].join(', ')}.`
        );
      }
    }
    return {
      kind,
      widgetName: spec.name,
      dataDriven: spec.dataDriven === true,
      displayName: spec.displayName ?? `RN ${pascal(spec.name)}`,
      description: spec.description ?? IOS_DEFAULT_DESCRIPTION,
      families,
      propsJSON: JSON.stringify(spec.props ?? {}),
      configParams: resolveConfigParams(spec),
    };
  });
}

/**
 * A Kotlin double-quoted string literal for arbitrary text. NOT `JSON.stringify`:
 * Kotlin interpolates `$` even inside a plain "..." literal (`$name` / `${expr}`),
 * which JSON escaping does not handle — so `$` MUST be escaped as `\$`, else
 * embedded JSON either fails to compile (`${...}`) or silently mangles a value
 * (`$word`). Escapes backslash + double-quote (so the literal stays closed), the
 * C-style whitespace escapes Kotlin recognizes (\n \r \t), and any other control
 * char as `\uXXXX`. Printable BMP chars and astral codepoints (emoji) pass
 * through literally — the generated .kt is written UTF-8. Iterates by codepoint
 * (`for...of`) so a surrogate pair (emoji) is copied whole, not split.
 */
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

/** A Swift string literal for arbitrary text — JSON escaping matches Swift for
 *  quotes/backslashes/newlines; emoji pass through literally in Swift source. */
function swiftString(s: string): string {
  return JSON.stringify(s);
}

/** Swift type & literal for a WidgetConfigParam. */
function swiftConfigParam(p: ResolvedConfigParam): string {
  const swiftType =
    p.type === 'boolean' ? 'Bool' : p.type === 'number' ? 'Double' : 'String';
  const swiftDefault =
    p.type === 'boolean'
      ? (p.defaultValue ? 'true' : 'false')
      : p.type === 'number'
        ? String(p.defaultValue)
        : swiftString(String(p.defaultValue));
  return `  @Parameter(title: ${swiftString(p.title)}, default: ${swiftDefault})\n  var ${p.name}: ${swiftType}`;
}

/** Render one WidgetKit `Widget` struct (plus optional `WidgetConfigurationIntent`
 *  when `configParams` is non-empty) from a resolved iOS widget. */
function renderIosWidgetStruct(w: ResolvedIosWidget): string {
  const providerArgs: string[] = [];
  if (w.widgetName) providerArgs.push(`widgetName: ${swiftString(w.widgetName)}`);
  if (w.dataDriven) {
    providerArgs.push('mode: .load');
  } else if (w.propsJSON && w.propsJSON !== '{}') {
    // A STANDARD Swift string literal (escaped JSON), NOT a raw string: a raw
    // string #"..."# is closed by the first `"#`, so props containing that
    // sequence would terminate it early and break compilation. swiftString()
    // (JSON.stringify) escapes quotes/backslashes the way a Swift literal needs.
    providerArgs.push(`mode: .render(propsJSON: ${swiftString(w.propsJSON)})`);
  } else {
    providerArgs.push('mode: .render');
  }
  const families = w.families.map((f) => `.${f}`).join(', ');
  const params = w.configParams ?? [];

  if (params.length > 0) {
    const intentName = `${w.kind}ConfigIntent`;
    const paramDecls = params.map(swiftConfigParam).join('\n\n');
    const encoderEntries = params
      .map((p) => `          ${swiftString(p.name)}: intent.${p.name}`)
      .join(',\n');
    const argsWithEncoder = [
      ...providerArgs,
      `configEncoder: { intent in\n        [\n${encoderEntries},\n        ]\n      }`,
    ]
      .map((a) => `        ${a}`)
      .join(',\n');
    return [
      `struct ${intentName}: WidgetConfigurationIntent {`,
      `  static var title: LocalizedStringResource = ${swiftString(`Configure ${w.displayName}`)}`,
      ``,
      paramDecls,
      `}`,
      ``,
      `struct ${w.kind}: Widget {`,
      `  let kind = ${swiftString(w.kind)}`,
      ``,
      `  var body: some WidgetConfiguration {`,
      `    AppIntentConfiguration(`,
      `      kind: kind,`,
      `      intent: ${intentName}.self,`,
      `      provider: RNWAppIntentTimelineProvider(`,
      argsWithEncoder,
      `      )`,
      `    ) { entry in`,
      `      RNWWidgetView(entry: entry)`,
      `    }`,
      `    .configurationDisplayName(${swiftString(w.displayName)})`,
      `    .description(${swiftString(w.description)})`,
      `    .supportedFamilies([${families}])`,
      `    .contentMarginsDisabled()`,
      `  }`,
      `}`,
    ].join('\n');
  }

  const args = providerArgs.map((a) => `        ${a}`).join(',\n');
  return [
    `struct ${w.kind}: Widget {`,
    `  let kind = ${swiftString(w.kind)}`,
    ``,
    `  var body: some WidgetConfiguration {`,
    `    StaticConfiguration(`,
    `      kind: kind,`,
    `      provider: RNWTimelineProvider(`,
    args,
    `      )`,
    `    ) { entry in`,
    `      RNWWidgetView(entry: entry)`,
    `    }`,
    `    .configurationDisplayName(${swiftString(w.displayName)})`,
    `    .description(${swiftString(w.description)})`,
    `    .supportedFamilies([${families}])`,
    `    .contentMarginsDisabled()`,
    `  }`,
    `}`,
  ].join('\n');
}

/**
 * Render the complete generated `index.swift` — the `@main` WidgetBundle plus one
 * `Widget` struct per resolved iOS widget. Pure + deterministic (idempotent), so
 * re-running prebuild produces byte-identical output.
 */
export function renderIosWidgetBundle(widgets: ResolvedIosWidget[]): string {
  const body = widgets.map((w) => `    ${w.kind}()`).join('\n');
  const structs = widgets.map(renderIosWidgetStruct).join('\n\n');
  const needsAppIntents = widgets.some((w) => (w.configParams?.length ?? 0) > 0);
  const imports = needsAppIntents
    ? `import AppIntents\nimport RNWidget\nimport SwiftUI\nimport WidgetKit`
    : `import RNWidget\nimport SwiftUI\nimport WidgetKit`;
  return `// GENERATED by @appsent-co/react-native-widget — DO NOT EDIT.
//
// This WidgetBundle is regenerated on every \`expo prebuild\` from the plugin's
// \`widgets\` option (your app config), so it always matches your declared
// widgets. To change a widget, edit the plugin config — not this file. To add a
// bespoke hand-written widget, put it in ANOTHER .swift file in this directory
// (the whole dir is a synchronized Xcode group, so it is compiled too).
//
// The provider logic (Hermes boot, [WidgetNode] entry, reload policy, SwiftUI
// render, Button(intent:) transport) lives in the RNWidget pod imported below.

${imports}

@main
struct RNWWidgetBundle: WidgetBundle {
  var body: some Widget {
${body}
  }
}

${structs}
`;
}

/** Resolve defaults from the Expo config (ios.bundleIdentifier / android.package).
 *  Exported for unit tests (drives the unified widgets resolution for both
 *  platforms without running a full `expo prebuild`). */
export function normalizeOpts(
  props: WithWidgetProps | undefined,
  config: { ios?: { bundleIdentifier?: string }; android?: { package?: string } }
): ResolvedOpts {
  const p = props ?? {};
  const iosBundleId = config.ios?.bundleIdentifier ?? 'com.example.app';
  const androidPkg = config.android?.package ?? 'com.example.app';
  // ONE source of truth: the validated `widgets` list, resolved into both platforms.
  const specs = resolveWidgetSpecs(p);
  return {
    appGroup: p.appGroup ?? `group.${iosBundleId}`,
    iosWidgetTargetName: p.iosWidgetTargetName ?? 'widget',
    iosWidgetDisplayName: p.iosWidgetDisplayName ?? 'RN Widget',
    iosDeploymentTarget: p.iosDeploymentTarget ?? '17.0',
    bundlePath: p.bundlePath ?? path.join('widget', 'dist', BUNDLE_FILE_NAME),
    nativePodPath:
      p.nativePodPath ?? '../node_modules/@appsent-co/react-native-widget',
    manageAppleTarget: p.manageAppleTarget !== false,
    androidWidgets: resolveAndroidWidgets(specs, androidPkg),
    iosWidgets: resolveIosWidgets(specs),
    androidNativeProjectPath:
      p.androidNativeProjectPath ??
      '../node_modules/@appsent-co/react-native-widget/android',
  };
}

/** Resolve the bundle source path, relative to the project root if not absolute. */
function resolveBundleSource(projectRoot: string, bundlePath: string): string {
  return path.isAbsolute(bundlePath)
    ? bundlePath
    : path.join(projectRoot, bundlePath);
}

/**
 * Resolve the directory holding the file templates. `tsc` compiles `src/*.ts`
 * into `plugin/build/`, so at runtime `__dirname` is `plugin/build` and the
 * templates ship one level up at `plugin/templates/`. When running straight from
 * `src` (e.g. ts-node), they sit next to the source instead. Try both.
 */
function templatesDir(...segments: string[]): string {
  const candidates = [
    path.join(__dirname, '..', 'templates'),
    path.join(__dirname, 'templates'),
  ];
  const base = candidates.find((dir) => fs.existsSync(dir)) ?? candidates[0];
  return path.join(base, ...segments);
}

/** Read a template, substitute `<placeholder>` tokens, return the result. */
function renderTemplate(
  templatePath: string,
  replacements: Record<string, string>
): string {
  let contents = fs.readFileSync(templatePath, 'utf8');
  for (const [token, value] of Object.entries(replacements)) {
    contents = contents.split(`<${token}>`).join(value);
  }
  return contents;
}

/** Write a file only if it does not already exist (idempotent scaffolding). */
function writeIfMissing(dest: string, contents: string): void {
  if (fs.existsSync(dest)) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, contents);
}

// ---------------------------------------------------------------------------
// iOS — App Group.
//
// Mutate config.ios.entitlements directly so (a) Expo writes the host app's
// entitlement and (b) apple-targets mirrors the app-group onto the widget target
// (it copies `config.ios.entitlements` app-groups when the target config omits
// them — ours sets them too, redundantly, for clarity). A withEntitlementsPlist
// pass also stamps the host entitlement plist for safety/idempotency.
// ---------------------------------------------------------------------------
const APP_GROUPS_KEY = 'com.apple.security.application-groups';

function withWidgetAppGroupIOS(
  config: Parameters<ConfigPlugin>[0],
  opts: ResolvedOpts
): ReturnType<ConfigPlugin> {
  // (a) Mutate the Expo config so the value is on config.ios.entitlements before
  //     apple-targets reads it.
  config.ios = config.ios ?? {};
  const entitlements = (config.ios.entitlements = config.ios.entitlements ?? {});
  const existing = entitlements[APP_GROUPS_KEY];
  const groups = Array.isArray(existing) ? (existing as string[]) : [];
  if (!groups.includes(opts.appGroup)) groups.push(opts.appGroup);
  entitlements[APP_GROUPS_KEY] = groups;

  // (b) Keep the host entitlement plist in sync via the standard mod.
  config = withEntitlementsPlist(config, (cfg) => {
    const cur = cfg.modResults[APP_GROUPS_KEY];
    const arr = Array.isArray(cur) ? (cur as string[]) : [];
    if (!arr.includes(opts.appGroup)) arr.push(opts.appGroup);
    cfg.modResults[APP_GROUPS_KEY] = arr;
    return cfg;
  });

  // (c) Stamp RNWAppGroup into the HOST app Info.plist so the app-process side
  //     (ReactWidgetCenterEngine -> RNWidgetStorage) opens the same suite as the
  //     widget extension (whose Info.plist carries it via the scaffold).
  return withInfoPlist(config, (cfg) => {
    cfg.modResults.RNWAppGroup = opts.appGroup;
    return cfg;
  });
}

// ---------------------------------------------------------------------------
// iOS — scaffold targets/<name>/ on disk from templates (generate-if-missing).
// Must run BEFORE apple-targets composes, because withTargetsDir globs the dir
// at plugin-eval time and require()s the configs that exist on disk.
// ---------------------------------------------------------------------------
function ensureIosWidgetTargetScaffold(
  projectRoot: string,
  opts: ResolvedOpts
): void {
  const targetDir = path.join(projectRoot, 'targets', opts.iosWidgetTargetName);

  writeIfMissing(
    path.join(targetDir, 'expo-target.config.js'),
    renderTemplate(templatesDir('ios-widget', 'expo-target.config.js'), {
      // The apple-targets target name must equal the directory name so its
      // Podfile loader (`target '<dir>' do`) attaches pods.rb to this target.
      targetName: opts.iosWidgetTargetName,
      iosDeploymentTarget: opts.iosDeploymentTarget,
      appGroup: opts.appGroup,
    })
  );

  // index.swift is GENERATED (overwritten) from the resolved widgets on every
  // prebuild — the single source of truth, so iOS always matches the `widgets`
  // config (and the JS registrations). Unlike the other scaffold files below
  // (generate-if-missing), this one is plugin-owned; bespoke widgets go in a
  // separate .swift in this dir. Written here (synchronously, before
  // apple-targets globs the dir) so the synchronized Xcode group picks it up.
  fs.mkdirSync(targetDir, { recursive: true });
  fs.writeFileSync(
    path.join(targetDir, 'index.swift'),
    renderIosWidgetBundle(opts.iosWidgets)
  );

  // An (otherwise empty) ObjC++ TU so Xcode links libc++ into this pure-Swift
  // extension — it statically links the RNWidget pod's Yoga/host-core C++.
  writeIfMissing(
    path.join(targetDir, 'RNWidgetLink.mm'),
    renderTemplate(templatesDir('ios-widget', 'RNWidgetLink.mm'), {})
  );

  writeIfMissing(
    path.join(targetDir, 'pods.rb'),
    renderTemplate(templatesDir('ios-widget', 'pods.rb'), {
      nativePodPath: opts.nativePodPath,
    })
  );

  // The widget extension Info.plist carries RNWAppGroup so the native runtime
  // opens the same UserDefaults suite the entitlement grants. apple-targets only
  // generates an Info.plist when one is absent, so ours wins.
  writeIfMissing(
    path.join(targetDir, 'Info.plist'),
    renderTemplate(templatesDir('ios-widget', 'Info.plist'), {
      appGroup: opts.appGroup,
      displayName: opts.iosWidgetDisplayName,
    })
  );

  // The app→widget push module (`ReactWidgetCenter`) is wired separately, in
  // withWidgetMainAppPodIOS: the host app gets the `RNWidgetReactCenter` pod
  // (React-Core-dependent), while the widget here links only `RNWidget` (the
  // React-free renderer). That keeps React out of the extension. See RNWidget.podspec
  // / RNWidgetReactCenter.podspec.
}

// ---------------------------------------------------------------------------
// iOS — copy the freshly-built bundle into the synchronized target dir at
// prebuild. The whole `targets/<name>/` folder is a synchronized Xcode group, so
// dropping widget.bundle.js there makes Xcode include it as a resource of the
// extension automatically (no pbxproj surgery). We also ship the precompiled
// widget.hbc sibling when present (RNWidgetRuntime.bundleURL() prefers it and
// falls back to the .js).
// ---------------------------------------------------------------------------
function withWidgetBundleIOS(
  config: Parameters<ConfigPlugin>[0],
  opts: ResolvedOpts
): ReturnType<ConfigPlugin> {
  return withDangerousMod(config, [
    'ios',
    async (cfg) => {
      const src = resolveBundleSource(
        cfg.modRequest.projectRoot,
        opts.bundlePath
      );
      const destDir = path.join(
        cfg.modRequest.projectRoot,
        'targets',
        opts.iosWidgetTargetName
      );
      const dest = path.join(destDir, BUNDLE_FILE_NAME);
      if (fs.existsSync(src)) {
        fs.mkdirSync(destDir, { recursive: true });
        fs.copyFileSync(src, dest);
      }
      // Also ship the precompiled bytecode sibling when it exists; the runtime
      // prefers widget.hbc and falls back to widget.bundle.js.
      const hbcSrc = path.join(path.dirname(src), HBC_FILE_NAME);
      if (fs.existsSync(hbcSrc)) {
        fs.mkdirSync(destDir, { recursive: true });
        fs.copyFileSync(hbcSrc, path.join(destDir, HBC_FILE_NAME));
      }
      return cfg;
    },
  ]);
}

// ---------------------------------------------------------------------------
// iOS — attach the RNWidget pod to the MAIN app target (Podfile mod), so the
// ReactWidgetCenter push module (compiled only when React headers are present)
// builds in the app process, AND raise the Podfile's iOS platform to the pod's
// floor (RNWidget requires iOS <iosDeploymentTarget>) so CocoaPods doesn't reject
// the app target. Both edits are idempotent and only ever raise the platform.
// ---------------------------------------------------------------------------
/**
 * Raise a Podfile `platform :ios, '<v>'` line to at least `min` (handles both the
 * quoted-literal and `podfile_properties[...] || '15.1'` forms). Never lowers it.
 */
export function raisePodfilePlatform(contents: string, min: string): string {
  const minN = parseFloat(min);
  return contents.replace(/platform\s+:ios,[^\n]*/, (line) => {
    const nums = line.match(/\d+\.\d+/g);
    const cur = nums && nums.length ? Math.max(...nums.map((n) => parseFloat(n))) : 0;
    return cur >= minN ? line : `platform :ios, '${min}'`;
  });
}

function withWidgetMainAppPodIOS(
  config: Parameters<ConfigPlugin>[0],
  opts: ResolvedOpts
): ReturnType<ConfigPlugin> {
  return withDangerousMod(config, [
    'ios',
    async (cfg) => {
      const podfile = path.join(
        cfg.modRequest.platformProjectRoot,
        'Podfile'
      );
      if (!fs.existsSync(podfile)) return cfg;
      const before = fs.readFileSync(podfile, 'utf8');

      // Raise the iOS platform to the widget pod's floor (only ever raises).
      let contents = raisePodfilePlatform(before, opts.iosDeploymentTarget);

      // Attach the native pods to the first (app) target, once:
      //   • RNWidget            — the React-free renderer (also lets the local
      //                           RNWidgetReactCenter resolve its `RNWidget` dep).
      //   • RNWidgetReactCenter — the app-only `ReactWidgetCenter` push TurboModule
      //                           (depends on React-Core). The widget's pods.rb uses
      //                           only `pod 'RNWidget'`, so React never enters the
      //                           ~30MB extension.
      if (!/pod\s+['"]RNWidget/.test(contents)) {
        const podLines = [
          `  pod 'RNWidget', :path => '${opts.nativePodPath}'`,
          `  pod 'RNWidgetReactCenter', :path => '${opts.nativePodPath}'`,
        ];
        const lines = contents.split('\n');
        const idx = lines.findIndex((l) =>
          /^\s*target\s+['"].+['"]\s+do\b/.test(l)
        );
        if (idx !== -1) {
          lines.splice(idx + 1, 0, ...podLines);
          contents = lines.join('\n');
        }
      }

      if (contents !== before) fs.writeFileSync(podfile, contents);
      return cfg;
    },
  ]);
}

// ---------------------------------------------------------------------------
// Android — INTERNET permission + AppWidgetProvider <receiver>.
// ---------------------------------------------------------------------------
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

/** XML-escape text for a strings.xml node body / attribute. A free-form
 *  `displayName`/`description` (e.g. "News & Weather") would otherwise emit a
 *  bare `&`/`<` and make strings.xml malformed, failing aapt. */
export function xmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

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
    templatesDir('android-widget', 'RnwWidgetProvider.kt.tmpl'),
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
          renderTemplate(templatesDir('android-widget', 'rnw_widget_info.xml'), {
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
          templatesDir('android-widget', 'rnw_widget_loading.xml'),
          {}
        )
      );
      mergeStringResource(
        path.join(mainRoot, 'res', 'values', 'strings.xml'),
        'widget_loading',
        WIDGET_LOADING
      );

      // Copy the bundle into assets once (all providers share it). The
      // precompiled widget.hbc sibling ships alongside it when present; the host
      // prefers the bytecode and falls back to widget.bundle.js.
      const src = resolveBundleSource(
        cfg.modRequest.projectRoot,
        opts.bundlePath
      );
      const assetsDir = path.join(mainRoot, 'assets');
      if (fs.existsSync(src)) {
        fs.mkdirSync(assetsDir, { recursive: true });
        fs.copyFileSync(src, path.join(assetsDir, BUNDLE_FILE_NAME));
      }
      const hbcSrc = path.join(path.dirname(src), HBC_FILE_NAME);
      if (fs.existsSync(hbcSrc)) {
        fs.mkdirSync(assetsDir, { recursive: true });
        fs.copyFileSync(hbcSrc, path.join(assetsDir, HBC_FILE_NAME));
      }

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

/**
 * @appsent-co/react-native-widget Expo config plugin.
 *
 * app.json:
 *   {
 *     "expo": {
 *       "plugins": [
 *         ["@appsent-co/react-native-widget", { "nativePodPath": "../../" }]
 *       ]
 *     }
 *   }
 *
 * Composes `@bacons/apple-targets` internally to create the iOS WidgetKit
 * extension — consumers list ONLY this plugin, not apple-targets.
 */
const withWidget: ConfigPlugin<WithWidgetProps | void> = (config, props) => {
  const opts = normalizeOpts(props ?? undefined, config);
  const projectRoot = config._internal?.projectRoot ?? process.cwd();

  // ── iOS ──────────────────────────────────────────────────────────────────
  // 1. App Group on the Expo config (host entitlement + apple-targets mirror).
  config = withWidgetAppGroupIOS(config, opts);

  if (opts.manageAppleTarget) {
    // 2. Scaffold targets/<name>/ on disk (generate-if-missing) BEFORE composing
    //    apple-targets — withTargetsDir globs + require()s the configs at eval.
    ensureIosWidgetTargetScaffold(projectRoot, opts);
    // 3. Reuse apple-targets internally (single plugin entry for the consumer).
    config = withApple(config);
    // 4. Copy the freshly-built bundle into the synchronized target dir.
    config = withWidgetBundleIOS(config, opts);
    // 5. Attach the native pod to the MAIN app target too (Podfile mod).
    config = withWidgetMainAppPodIOS(config, opts);
  }

  // ── Android ────────────────────────────────────────────────────────────────
  config = withWidgetAndroid(config, opts);

  return config;
};

export default withWidget;
