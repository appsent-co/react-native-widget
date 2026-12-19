import {
  AndroidConfig, type ConfigPlugin, withAndroidManifest, withDangerousMod, withStringsXml, XML,
} from 'expo/config-plugins';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { withWidgetLinking } from './androidLinking';
import { writePickerStrings } from './locales';
import { copyChanged, renderTemplate, stageBundle, stageFonts, writeIfMissing } from './files';
import type { ResolvedAndroidWidget, ResolvedOpts } from './options';

const MANAGED_RECEIVER = /\.Rnw[A-Za-z0-9_]*WidgetProvider$/;

export const withWidgetAndroid: ConfigPlugin<ResolvedOpts> = (config, opts) => {
  config = AndroidConfig.Permissions.withPermissions(config, ['android.permission.INTERNET']);
  config = withWidgetReceivers(config, opts);
  config = withWidgetStrings(config, opts);
  config = withDangerousMod(config, ['android', async cfg => {
    const { projectRoot, platformProjectRoot } = cfg.modRequest;
    const main = path.join(platformProjectRoot, 'app/src/main');
    for (const widget of opts.androidWidgets) {
      await scaffoldWidget(projectRoot, main, widget);
    }
    writeIfMissing(
      path.join(main, 'res/layout/rnw_widget_loading.xml'),
      renderTemplate('android-widget/rnw_widget_loading.xml')
    );
    writePickerStrings(path.join(main, 'res'), opts.androidWidgets);
    stageFonts(projectRoot, opts.fonts, path.join(main, 'assets/rnw_fonts'));
    stageBundle(projectRoot, opts.bundlePath, path.join(main, 'assets'));
    return cfg;
  }]);

  return withWidgetLinking(config, opts);
};

const withWidgetReceivers: ConfigPlugin<ResolvedOpts> = (config, opts) =>
  withAndroidManifest(config, cfg => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults);
    const wanted = new Set(opts.androidWidgets.map(w => w.fqcn));
    // Only remove obsolete generated receivers. Leave custom class names alone.
    const receivers = (app.receiver ?? []).filter(receiver => {
      const name = receiver.$?.['android:name'];
      return !name || !MANAGED_RECEIVER.test(name) || wanted.has(name);
    });

    for (const widget of opts.androidWidgets) {
      const label = `@string/${widget.labelStringName}`;
      const existing = receivers.find(r => r.$?.['android:name'] === widget.fqcn);
      if (existing) {
        // Preserve custom labels. Expo does not type this attribute on receivers.
        const attrs = existing.$ as Record<string, string | undefined>;
        attrs['android:label'] ??= label;
        attrs['android:enabled'] = '@bool/rnw_widgets_enabled';
        continue;
      }
      receivers.push({
        $: {
          'android:name': widget.fqcn,
          'android:exported': 'true',
          'android:enabled': '@bool/rnw_widgets_enabled',
          'android:label': label,
        },
        'intent-filter': [{
          action: [{ $: { 'android:name': 'android.appwidget.action.APPWIDGET_UPDATE' } }],
        }],
        'meta-data': [{
          $: {
            'android:name': 'android.appwidget.provider',
            'android:resource': `@xml/${widget.infoResource}`,
          },
        }],
      } as unknown as (typeof receivers)[number]);
    }
    app.receiver = receivers;
    return cfg;
  });

const withWidgetStrings: ConfigPlugin<ResolvedOpts> = (config, opts) =>
  withStringsXml(config, cfg => {
    // Expo escapes the raw values. Only add names the app hasn't defined.
    const existing = new Set(cfg.modResults.resources.string?.map(item => item.$.name));
    const values = [{ name: 'widget_loading', value: 'Loading…' }];
    for (const widget of opts.androidWidgets) {
      values.push(
        { name: widget.labelStringName, value: widget.label },
        { name: widget.descriptionStringName, value: widget.description }
      );
    }
    const additions = values
      .filter(({ name }) => !existing.has(name))
      .map(item => AndroidConfig.Resources.buildResourceItem(item));
    cfg.modResults = AndroidConfig.Strings.setStringItem(additions, cfg.modResults);
    return cfg;
  });

async function scaffoldWidget(projectRoot: string, main: string, widget: ResolvedAndroidWidget) {
  const res = path.join(main, 'res');
  const infoXml = path.join(res, 'xml', `${widget.infoResource}.xml`);
  writeIfMissing(
    path.join(main, 'java', widget.fqcn.replace(/\./g, '/') + '.kt'),
    renderAndroidWidgetProvider(widget)
  );
  writeIfMissing(infoXml, renderTemplate('android-widget/rnw_widget_info.xml', {
    descriptionResource: widget.descriptionStringName,
  }));

  const preview = `${widget.infoResource}_preview`;
  copyAndroidPreviewImage(widget.previewImagePath, projectRoot, res, preview);
  const size = widget.size;
  // Launcher cells are estimates. Android 12 uses targetCell* for placement.
  // A max bound has to fit the wider landscape cells as well as portrait.
  // Using the minimum cell estimate here can lock a resizable widget at 2 columns.
  const dp = (cells: number, cellDp = 70) => (cellDp * cells - 30) + 'dp';
  await updateProviderAttributes(infoXml, {
    ...(size && {
      'android:targetCellWidth': String(size.width),
      'android:targetCellHeight': String(size.height),
      'android:minWidth': dp(size.width),
      'android:minHeight': dp(size.height),
      'android:minResizeWidth': dp(size.minWidth ?? size.width),
      'android:minResizeHeight': dp(size.minHeight ?? size.height),
      'android:maxResizeWidth': size.maxWidth ? dp(size.maxWidth, 160) : undefined,
      'android:maxResizeHeight': size.maxHeight ? dp(size.maxHeight, 110) : undefined,
    }),
    'android:previewImage': drawableExists(res, preview) ? `@drawable/${preview}` : undefined,
    'android:configure': widget.configureActivity?.trim() || undefined,
  });
}

async function updateProviderAttributes(file: string, values: Record<string, string | undefined>) {
  if (!fs.existsSync(file)) return;
  const xml = await XML.readXMLAsync({ path: file });
  const provider = xml['appwidget-provider'] as { $?: Record<string, string> } | undefined;
  if (!provider?.$) throw new Error(`[react-native-widget] Invalid appwidget-provider in ${file}`);

  let changed = false;
  for (const [key, value] of Object.entries(values)) {
    if (provider.$[key] === value) continue;
    changed = true;
    if (value === undefined) delete provider.$[key];
    else provider.$[key] = value;
  }
  if (changed) await XML.writeXMLAsync({ path: file, xml });
}

export function reconcilePreviewImage(infoXmlPath: string, drawableName: string, present: boolean) {
  return updateProviderAttributes(infoXmlPath, {
    'android:previewImage': present ? `@drawable/${drawableName}` : undefined,
  });
}

export function reconcileConfigureActivity(infoXmlPath: string, configureActivity: string | undefined) {
  return updateProviderAttributes(infoXmlPath, {
    'android:configure': configureActivity?.trim() || undefined,
  });
}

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

export function copyAndroidPreviewImage(
  previewImagePath: string | undefined,
  projectRoot: string,
  resRoot: string,
  previewName: string
): void {
  if (!previewImagePath) return;
  const src = path.resolve(projectRoot, previewImagePath);
  if (!fs.existsSync(src)) {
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
  copyChanged(src, path.join(drawableDir, `${previewName}.${ext}`));
}

// Kotlin interpolates dollar signs and does not accept JSON's form-feed escape.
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

export function providerTemplateValues(widget: ResolvedAndroidWidget) {
  const widgetNameArg = widget.name ? `, ${kotlinString(widget.name)}` : '';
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

export function renderAndroidWidgetProvider(widget: ResolvedAndroidWidget): string {
  return renderTemplate('android-widget/RnwWidgetProvider.kt.tmpl', {
    package: widget.fqcn.slice(0, widget.fqcn.lastIndexOf('.')),
    className: widget.className,
    ...providerTemplateValues(widget),
  });
}
