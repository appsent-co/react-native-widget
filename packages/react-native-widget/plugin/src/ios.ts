import {
  type ConfigPlugin,
  withDangerousMod,
  withEntitlementsPlist,
  withInfoPlist,
  withPodfile,
} from 'expo/config-plugins';
import plist, { type PlistObject } from '@expo/plist';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { withXcodeProjectBeta } from '@bacons/apple-targets/build/with-bacons-xcode';
import { writePickerStrings } from './locales';
import { writeChanged, renderTemplate, prepareBundle, stageFonts, writeIfMissing } from './files';
import type { ResolvedOpts } from './options';
import { renderIosWidgetBundle } from './swift';

// apple-targets discovers targets at config evaluation time, before Expo runs mods.
const withApple = require('@bacons/apple-targets/app.plugin') as ConfigPlugin;
const APP_GROUPS_KEY = 'com.apple.security.application-groups';

export function xmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function addGroup(groups: unknown, appGroup: string): string[] {
  return Array.from(new Set([...(Array.isArray(groups) ? groups : []), appGroup]));
}

export const withWidgetIOS: ConfigPlugin<ResolvedOpts> = (config, opts) => {
  // apple-targets reads config immediately. Expo writes the host plist later.
  config.ios ??= {};
  const entitlements = (config.ios.entitlements ??= {});
  entitlements[APP_GROUPS_KEY] = addGroup(entitlements[APP_GROUPS_KEY], opts.appGroup);
  config = withEntitlementsPlist(config, cfg => {
    cfg.modResults[APP_GROUPS_KEY] = addGroup(cfg.modResults[APP_GROUPS_KEY], opts.appGroup);
    return cfg;
  });
  config = withInfoPlist(config, cfg => {
    cfg.modResults.RNWAppGroup = opts.appGroup;
    return cfg;
  });

  if (!opts.manageAppleTarget) return config;
  ensureIosWidgetTargetScaffold(
    config._internal?.projectRoot ?? process.cwd(),
    opts,
    config.ios?.version ?? config.version,
    process.env.EAS_BUILD_IOS_BUILD_NUMBER || config.ios?.buildNumber
  );
  // Expo runs mods in reverse order. Register before apple-targets creates its group.
  config = withXcodeProjectBeta(config, cfg => {
    const target = cfg.modResults.rootObject.props.targets.find(t => t.props.name === opts.iosWidgetTargetName);
    if (!target || !('fileSystemSynchronizedGroups' in target.props)) return cfg;
    for (const group of target.props.fileSystemSynchronizedGroups ?? []) {
      for (const exception of group.props.exceptions ?? []) {
        if ('target' in exception.props && exception.props.target === target) {
          const files = exception.props.membershipExceptions ??= [];
          if (!files.includes('pods.rb')) files.push('pods.rb');
        }
      }
    }
    return cfg;
  });
  config = withApple(config);
  config = withDangerousMod(config, ['ios', async cfg => {
    const root = cfg.modRequest.projectRoot;
    if (opts.strictIosTargets) {
      const unexpected = fs.readdirSync(path.join(root, 'targets'), { withFileTypes: true })
        .filter(entry => entry.isDirectory() && entry.name !== opts.iosWidgetTargetName)
        .map(entry => 'targets/' + entry.name)
        .sort();
      if (unexpected.length) {
        throw new Error('[react-native-widget] Unexpected iOS target directories: ' +
          unexpected.join(', ') + '. Disable strictIosTargets if these targets are intentional.');
      }
    }
    await prepareBundle(root, opts, path.join(root, 'targets', opts.iosWidgetTargetName));
    return cfg;
  }]);

  // Only the extension targets iOS 17. Leave the app's deployment target alone.
  return withPodfile(config, cfg => {
    cfg.modResults.contents = attachWidgetPods(cfg.modResults.contents, opts.nativePodPath);
    return cfg;
  });
};

function ensureIosWidgetTargetScaffold(projectRoot: string, opts: ResolvedOpts, version = '1.0.0', build = '1'): void {
  const dir = path.join(projectRoot, 'targets', opts.iosWidgetTargetName);
  const targetFile = path.join(dir, 'expo-target.config.js');
  const original = fs.existsSync(targetFile) ? fs.readFileSync(targetFile, 'utf8') : '';
  const template = renderTemplate('ios-widget/expo-target.config.js', {
    targetName: JSON.stringify(opts.iosWidgetTargetName),
    displayName: JSON.stringify(opts.iosWidgetDisplayName),
    iosDeploymentTarget: JSON.stringify(opts.iosDeploymentTarget),
    appGroup: JSON.stringify(opts.appGroup),
  });
  // Preserve custom fields in existing scaffolds, including the editable 0.2.0 template.
  let target = original || template;
  if (original.includes('Scaffolded by @appsent-co/react-native-widget')) {
    // apple-targets sets INFOPLIST_KEY_CFBundleDisplayName, overriding Info.plist.
    // Older scaffolds omit displayName. Update only the generated fields.
    const display = '  displayName: ' + JSON.stringify(opts.iosWidgetDisplayName) + ',';
    target = /^  displayName: /m.test(target)
      ? target.replace(/^  displayName: .*$/m, () => display)
      : target.replace(/^  name: .+,$/m, line => line + '\n' + display);
    target = target
      .replace(/^  deploymentTarget: .+,$/m, () => '  deploymentTarget: ' + JSON.stringify(opts.iosDeploymentTarget) + ',')
      .replace(/^    'com\.apple\.security\.application-groups': \[[^\]]+\],$/m,
        () => "    'com.apple.security.application-groups': [" + JSON.stringify(opts.appGroup) + '],');
  }
  const base = target.replace(/\n\/\/ RNWidget managed bundle identifier\nmodule\.exports\.bundleIdentifier = .*;\n/, '');
  const id = opts.iosWidgetBundleIdentifier;
  const override = '\n// RNWidget managed bundle identifier\nmodule.exports.bundleIdentifier = ' + JSON.stringify(id) + ';\n';
  writeChanged(targetFile, id ? base + override : base);
  // apple-targets requires this module on each evaluation, including repeated
  // config reads in the same Node process.
  delete require.cache[require.resolve(targetFile)];
  writePickerStrings(dir, opts.iosWidgets);
  writeIfMissing(path.join(dir, 'PrivacyInfo.xcprivacy'), plist.build({
    NSPrivacyTracking: false,
    NSPrivacyCollectedDataTypes: [],
    NSPrivacyAccessedAPITypes: [
      { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults',
        NSPrivacyAccessedAPITypeReasons: ['1C8F.1', 'CA92.1'] },
      { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryFileTimestamp',
        NSPrivacyAccessedAPITypeReasons: ['C617.1'] },
    ],
  }));

  // Preserve user changes outside the managed version and font keys.
  writeChanged(path.join(dir, 'index.swift'), renderIosWidgetBundle(opts.iosWidgets));
  // An Objective-C++ file causes Xcode to link libc++ for Yoga and the host core.
  writeIfMissing(path.join(dir, 'RNWidgetLink.mm'), renderTemplate('ios-widget/RNWidgetLink.mm'));
  writeIfMissing(
    path.join(dir, 'pods.rb'),
    renderTemplate('ios-widget/pods.rb', { nativePodPath: opts.nativePodPath })
  );
  writeIfMissing(
    path.join(dir, 'Info.plist'),
    renderTemplate('ios-widget/Info.plist', {
      appGroup: xmlEscape(opts.appGroup),
      displayName: xmlEscape(opts.iosWidgetDisplayName),
    })
  );
  const file = path.join(dir, 'Info.plist');
  const info = plist.parse(fs.readFileSync(file, 'utf8')) as PlistObject;
  const fonts = stageFonts(projectRoot, opts.fonts, dir);
  const existing = Array.isArray(info.UIAppFonts) ? info.UIAppFonts : [];
  writeChanged(file, plist.build({
    ...info,
    RNWAppGroup: opts.appGroup,
    CFBundleDisplayName: opts.iosWidgetDisplayName,
    CFBundleShortVersionString: version,
    CFBundleVersion: build,
    ...(fonts.length && { UIAppFonts: Array.from(new Set([...existing, ...fonts])) }),
  }));
}

function belowMinimum(version: string, minimum: string): boolean {
  // Numeric comparison keeps 17.10 above 17.2, including optional patch versions.
  return version.localeCompare(minimum, 'en', { numeric: true }) < 0;
}

/** Update a literal or Expo fallback without removing the deployment-target setting. */
export function raisePodfilePlatform(contents: string, min: string): string {
  const platform = /^([ \t]*platform\s+:ios,\s*(?:podfile_properties\[['"]ios\.deploymentTarget['"]\]\s*\|\|\s*)?)(['"])(\d+(?:\.\d+)*)\2/m;
  return contents.replace(platform, (match, prefix, quote, version) =>
    belowMinimum(version, min) ? `${prefix}${quote}${min}${quote}` : match
  );
}

/** Only the app target links React. The extension's pods.rb links RNWidget alone. */
function attachWidgetPods(contents: string, podPath: string): string {
  const lines = contents.split('\n');
  const target = lines.findIndex(line => /^\s*target\s+['"].+['"]\s+do\b/.test(line));
  if (target === -1) return contents;
  const app = lines.slice(target + 1);
  const nextTarget = app.findIndex(line => /^\s*target\s+/.test(line));
  const body = (nextTarget === -1 ? app : app.slice(0, nextTarget)).join('\n');
  const missing = ['RNWidget', 'RNWidgetReactCenter']
    .filter(name => !new RegExp(`^\\s*pod\\s+['"]${name}['"]`, 'm').test(body))
    .map(name => `  pod '${name}', :path => '${podPath}'`);
  lines.splice(target + 1, 0, ...missing);
  return lines.join('\n');
}
