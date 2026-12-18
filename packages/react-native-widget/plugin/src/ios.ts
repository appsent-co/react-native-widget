import {
  type ConfigPlugin,
  withDangerousMod,
  withEntitlementsPlist,
  withInfoPlist,
  withPodfile,
  withPodfileProperties,
} from '@expo/config-plugins';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renderTemplate, stageBundle, writeIfMissing } from './files';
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
  ensureIosWidgetTargetScaffold(config._internal?.projectRoot ?? process.cwd(), opts);
  config = withApple(config);
  config = withDangerousMod(config, ['ios', async cfg => {
    const root = cfg.modRequest.projectRoot;
    stageBundle(root, opts.bundlePath, path.join(root, 'targets', opts.iosWidgetTargetName));
    return cfg;
  }]);

  // Expo can override the Podfile's literal fallback via Podfile.properties.json.
  config = withPodfileProperties(config, cfg => {
    const current = cfg.modResults['ios.deploymentTarget'];
    if (current && belowMinimum(current, opts.iosDeploymentTarget)) {
      cfg.modResults['ios.deploymentTarget'] = opts.iosDeploymentTarget;
    }
    return cfg;
  });
  return withPodfile(config, cfg => {
    const { contents } = cfg.modResults;
    const raised = raisePodfilePlatform(contents, opts.iosDeploymentTarget);
    cfg.modResults.contents = attachWidgetPods(raised, opts.nativePodPath);
    return cfg;
  });
};

function ensureIosWidgetTargetScaffold(projectRoot: string, opts: ResolvedOpts): void {
  const dir = path.join(projectRoot, 'targets', opts.iosWidgetTargetName);
  writeIfMissing(
    path.join(dir, 'expo-target.config.js'),
    renderTemplate('ios-widget/expo-target.config.js', {
      targetName: opts.iosWidgetTargetName,
      iosDeploymentTarget: opts.iosDeploymentTarget,
      appGroup: opts.appGroup,
    })
  );

  // Only index.swift is regenerated. Leave customized scaffold files intact.
  fs.writeFileSync(path.join(dir, 'index.swift'), renderIosWidgetBundle(opts.iosWidgets));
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
