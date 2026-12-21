import { assertValidAndroidAssetName } from 'expo/config-plugins';
import * as path from 'node:path';

export const BUNDLE_FILE_NAME = 'widget.bundle.js';
const WIDGET_FAMILIES = [
  'systemSmall', 'systemMedium', 'systemLarge', 'systemExtraLarge',
  'accessoryCircular', 'accessoryRectangular', 'accessoryInline',
] as const;
export type WidgetFamily = (typeof WIDGET_FAMILIES)[number];

/** User-editable configuration exposed through ctx.config and useWidgetConfig(). */
export type WidgetConfigParam = {
  name: string;
  /** Label for this parameter in the iOS widget settings. */
  title: string;
  /** Defaults to 'string'. */
  type?: 'string' | 'boolean' | 'number';
  default?: string | boolean | number;
};

type PickerText = string | Record<string, string>;
type Translations = { translations?: { displayName?: Record<string, string>; description?: Record<string, string> } };

function fallback(text: PickerText | undefined): string | undefined {
  if (typeof text === 'string' || text === undefined) return text;
  if (!Object.keys(text).length) throw new Error('Empty picker translation map');
  for (const [locale, value] of Object.entries(text)) {
    if (!/^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|[0-9]{3}))?$/.test(locale) ||
        typeof value !== 'string') throw new Error('Invalid picker translation for ' + locale);
  }
  return text.en ?? Object.values(text)[0];
}

/** Both platforms use the same registration name. Keep generated identities stable after release. */
export type WidgetSpec = {
  /** Must match the unique name passed to registerWidget. */
  name: string;
  /** Picker title. Defaults to RN <Name>. */
  displayName?: PickerText;
  description?: PickerText;
  /** Run the loader instead of rendering static props. */
  dataDriven?: boolean;
  props?: Record<string, unknown>;
  /** AppIntent parameters on iOS and configuration defaults on Android. */
  configParams?: WidgetConfigParam[];
  /** Android configuration Activity name (absolute or relative). */
  androidConfigureActivity?: string;
  /** Defaults to systemMedium. */
  families?: WidgetFamily[];
  /** Stable WidgetKit kind, including spaces or punctuation. */
  iosKind?: string;
  /** Override the generated Android provider class name. */
  androidClassName?: string;
  /** Override the provider's XML resource name. */
  androidInfoResource?: string;
  /** Static Android picker preview. Absolute or relative to the app root. */
  androidPreviewImage?: string;
  /** Launcher grid cells for initial placement and resize bounds. */
  androidSize?: {
    width: number;
    height: number;
    minWidth?: number;
    minHeight?: number;
    maxWidth?: number;
    maxHeight?: number;
  };
};

export type WithWidgetProps = {
  /** Required at prebuild. Both platforms use this list. */
  widgets?: WidgetSpec[];
  /** Static font files named after their PostScript face. */
  fonts?: string[];
  /** Shared App Group. Defaults to group.<ios.bundleIdentifier>. */
  appGroup?: string;
  /** Full extension identifier or a suffix beginning with a dot. */
  iosWidgetBundleIdentifier?: string;
  /** Directory under targets/ and the matching Xcode target name. */
  iosWidgetTargetName?: string;
  iosWidgetDisplayName?: string;
  /** Fail iOS prebuild on other directories in targets/. Defaults to false. */
  strictIosTargets?: boolean;
  iosDeploymentTarget?: string;
  /** Absolute or project-relative. Defaults to widget/dist/widget.bundle.js. */
  bundlePath?: string;
  /** Build this entry during prebuild. Omit to stage an existing bundle. */
  entry?: string;
  maxImageBytes?: number;
  /** RNWidget pod path relative to ios/. */
  nativePodPath?: string;
  /** Set false to manage the WidgetKit extension yourself. */
  manageAppleTarget?: boolean;
  /** Manual Gradle path for apps that have disabled React Native autolinking. */
  androidNativeProjectPath?: string;
};

export type ResolvedAndroidWidget = Translations & {
  size?: WidgetSpec['androidSize'];
  className: string;
  fqcn: string;
  name: string;
  dataDriven: boolean;
  propsJSON: string;
  infoResource: string;
  descriptionStringName: string;
  description: string;
  labelStringName: string;
  label: string;
  previewImagePath?: string;
  defaultConfigJSON?: string;
  configureActivity?: string;
};

export type ResolvedConfigParam = {
  name: string;
  title: string;
  type: 'string' | 'boolean' | 'number';
  defaultValue: string | boolean | number;
};

export type ResolvedIosWidget = Translations & {
  swiftName: string;
  kind: string;
  widgetName: string;
  dataDriven: boolean;
  displayName: string;
  description: string;
  families: WidgetFamily[];
  propsJSON: string;
  configParams?: ResolvedConfigParam[];
};

export type ResolvedOpts = Required<Omit<WithWidgetProps, 'widgets' | 'maxImageBytes'>> & {
  maxImageBytes?: number;
  androidWidgets: ResolvedAndroidWidget[];
  iosWidgets: ResolvedIosWidget[];
};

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

function assertIdentifier(id: string, label: string, widgetName: string): void {
  if (!IDENTIFIER_RE.test(id)) {
    throw new Error(
      `[react-native-widget] widget name ${JSON.stringify(widgetName)} ` +
        `produces an invalid ${label} "${id}". Use an alphanumeric name (internal ` +
        `hyphens/underscores allowed), e.g. "my-widget".`
    );
  }
}

// Generated parameter names must avoid Swift/Kotlin keywords and AppIntent fields.
const RESERVED_CONFIG_PARAM_NAMES = new Set([
  'title', 'description', 'parameterSummary', 'isDiscoverable', 'openAppWhenRun',
  'authenticationPolicy', 'default', 'class', 'struct', 'enum', 'func', 'fun',
  'var', 'val', 'let', 'in', 'is', 'as', 'for', 'if', 'else', 'when', 'switch',
  'case', 'return', 'repeat', 'while', 'where', 'self', 'Self', 'super', 'true',
  'false', 'nil', 'null', 'init', 'import', 'protocol', 'extension', 'object',
  'package', 'static', 'public', 'private', 'internal', 'fileprivate', 'open', 'override',
]);

function resolveConfigParams(spec: WidgetSpec): ResolvedConfigParam[] {
  const raw = spec.configParams ?? [];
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
      if (typeof param.default === 'number' && !Number.isFinite(param.default)) {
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

function normalizeWidgets(widgets: WidgetSpec[]) {
  const names = new Set<string>();
  return widgets.map((spec) => {
    const name = spec.name?.trim();
    if (!name) {
      throw new Error('[react-native-widget] every widget needs a non-empty `name`.');
    }
    if (names.has(name)) {
      throw new Error(`[react-native-widget] two widgets share the name "${name}".`);
    }
    names.add(name);

    const suffix = pascal(spec.name);
    return {
      spec,
      suffix,
      dataDriven: spec.dataDriven === true,
      translations: {
        displayName: typeof spec.displayName === 'object' ? spec.displayName : undefined,
        description: typeof spec.description === 'object' ? spec.description : undefined,
      },
      displayName: fallback(spec.displayName) ?? `RN ${suffix}`,
      propsJSON: JSON.stringify(spec.props ?? {}),
      configParams: resolveConfigParams(spec),
    };
  });
}

type NormalizedWidgets = ReturnType<typeof normalizeWidgets>;

function androidWidgets(widgets: NormalizedWidgets, androidPkg: string): ResolvedAndroidWidget[] {
  const classes = new Set<string>();
  const resources = new Set<string>();
  return widgets.map(({ spec, suffix, dataDriven, translations, displayName, propsJSON, configParams }) => {
    const className = spec.androidClassName ?? `Rnw${suffix}WidgetProvider`;
    assertIdentifier(className, 'Android provider class', spec.name);
    // Provider filenames also have to be unique on case-insensitive filesystems.
    if (classes.has(className.toLowerCase())) {
      throw new Error(`[react-native-widget] duplicate Android provider class "${className}".`);
    }
    classes.add(className.toLowerCase());

    const infoResource = spec.androidInfoResource ?? `${snake(className)}_info`;
    assertValidAndroidAssetName(infoResource, 'react-native-widget');
    if (resources.has(infoResource)) {
      throw new Error(`[react-native-widget] duplicate Android info resource "${infoResource}".`);
    }
    resources.add(infoResource);

    const size = spec.androidSize;
    if (size) {
      for (const [target, min, max] of [
        [size.width, size.minWidth ?? size.width, size.maxWidth ?? Number.MAX_SAFE_INTEGER],
        [size.height, size.minHeight ?? size.height, size.maxHeight ?? Number.MAX_SAFE_INTEGER],
      ]) {
        if (![min, target, max].every(Number.isSafeInteger) || min < 1 || min > target ||
            max < target) throw new Error('Invalid androidSize for ' + spec.name);
      }
    }
    const defaults = Object.fromEntries(configParams.map(p => [p.name, p.defaultValue]));
    return {
      size,
      className,
      fqcn: `${androidPkg}.${className}`,
      name: spec.name,
      dataDriven,
      propsJSON,
      infoResource,
      descriptionStringName: `${infoResource}_description`,
      translations,
      description: fallback(spec.description) ?? 'React-rendered widget',
      labelStringName: `${infoResource}_label`,
      label: displayName,
      previewImagePath: spec.androidPreviewImage,
      defaultConfigJSON: JSON.stringify(defaults),
      configureActivity: spec.androidConfigureActivity,
    };
  });
}

function iosWidgets(widgets: NormalizedWidgets): ResolvedIosWidget[] {
  const kinds = new Set<string>();
  const types = new Set(['RNWWidgetBundle']);
  return widgets.map(({ spec, suffix, dataDriven, translations, displayName, propsJSON, configParams }) => {
    const kind = spec.iosKind ?? `RNW${suffix}Widget`;
    if (!kind.trim()) throw new Error('Empty iOS widget kind');
    if (kinds.has(kind)) throw new Error('duplicate iOS widget kind ' + kind);
    kinds.add(kind);
    const swiftName = /^[A-Z][A-Za-z0-9_]*$/.test(kind) ? kind : `RNW${suffix}Widget`;
    assertIdentifier(swiftName, 'Swift type', spec.name);
    const generated = configParams.length ? [swiftName, `${swiftName}ConfigIntent`] : [swiftName];
    for (const name of generated) {
      if (types.has(name)) {
        throw new Error(`[react-native-widget] duplicate iOS widget kind or generated type "${name}".`);
      }
      types.add(name);
    }
    const families: WidgetFamily[] = spec.families ?? ['systemMedium'];
    if (families.length === 0 || families.some(f => !WIDGET_FAMILIES.includes(f))) {
      throw new Error(
        `[react-native-widget] invalid iOS widget family for "${spec.name}". Choose from ${WIDGET_FAMILIES.join(', ')}.`
      );
    }
    return {
      swiftName,
      kind,
      widgetName: spec.name,
      dataDriven,
      displayName,
      translations,
      description: fallback(spec.description) ?? 'A React-rendered home-screen widget (Hermes + Yoga + SwiftUI).',
      families,
      propsJSON,
      configParams,
    };
  });
}

export function resolveIosWidgets(specs: WidgetSpec[]): ResolvedIosWidget[] {
  return iosWidgets(normalizeWidgets(specs));
}

export function normalizeOpts(
  props: WithWidgetProps | undefined,
  config: { ios?: { bundleIdentifier?: string }; android?: { package?: string } }
): ResolvedOpts {
  const p = props ?? {};
  const iosBundleId = config.ios?.bundleIdentifier ?? 'com.example.app';
  const androidPkg = config.android?.package ?? 'com.example.app';
  if (!p.widgets?.length) {
    throw new Error('[react-native-widget] the `widgets` option is required. Specify at least one widget.');
  }
  if (p.iosDeploymentTarget && !/^(?:1[7-9]|[2-9][0-9])(?:\.\d+){0,2}$/.test(p.iosDeploymentTarget)) {
    throw new Error('iosDeploymentTarget is the extension target and must be iOS 17 or later.');
  }
  if (p.entry !== undefined && !p.entry.trim()) throw new Error('Widget entry must be a non-empty path');
  if (p.entry && p.bundlePath && path.basename(p.bundlePath) !== BUNDLE_FILE_NAME) {
    throw new Error('With entry, bundlePath must end in ' + BUNDLE_FILE_NAME);
  }
  const widgets = normalizeWidgets(p.widgets);
  return {
    entry: p.entry ?? '',
    maxImageBytes: p.maxImageBytes,
    fonts: p.fonts ?? [],
    appGroup: p.appGroup ?? `group.${iosBundleId}`,
    iosWidgetBundleIdentifier: p.iosWidgetBundleIdentifier ?? '',
    iosWidgetTargetName: p.iosWidgetTargetName ?? 'widget',
    iosWidgetDisplayName: p.iosWidgetDisplayName ?? 'RN Widget',
    iosDeploymentTarget: p.iosDeploymentTarget ?? '17.0',
    bundlePath: p.bundlePath ?? path.join('widget', 'dist', BUNDLE_FILE_NAME),
    nativePodPath:
      p.nativePodPath ?? '../node_modules/@appsent-co/react-native-widget',
    strictIosTargets: p.strictIosTargets === true,
    manageAppleTarget: p.manageAppleTarget !== false,
    androidWidgets: androidWidgets(widgets, androidPkg),
    iosWidgets: iosWidgets(widgets),
    androidNativeProjectPath: p.androidNativeProjectPath ?? '',
  };
}
