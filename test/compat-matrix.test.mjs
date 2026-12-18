// Compatibility matrix verification for Expo 55-58 & React Native 0.83-0.88.
//
// Validates package peerDependency ranges, config plugin Gradle/Podfile
// transforms across RN 0.83-0.88 & Expo 55-58 templates, unpinned Android
// dependencies, podspec Hermes reuse, and hermesc resolution.
//
// Run: node test/compat-matrix.test.mjs

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveHermesc } from '../packages/react-native-widget/bundler.mjs';

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkgRoot = resolve(root, 'packages/react-native-widget');

const {
  patchRootGradleKotlinSerialization,
  raisePodfilePlatform,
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

function parseSemver(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v.trim());
  if (!m) throw new Error(`Invalid semver: ${v}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function satisfiesGte(version, range) {
  const m = /^>=\s*(\d+\.\d+\.\d+)$/.exec(range.trim());
  if (!m) return false;
  const a = parseSemver(version);
  const b = parseSemver(m[1]);
  for (let i = 0; i < 3; i++) {
    if (a[i] > b[i]) return true;
    if (a[i] < b[i]) return false;
  }
  return true;
}

const pkg = JSON.parse(readFileSync(resolve(pkgRoot, 'package.json'), 'utf8'));

// Targets can be driven via env (CI matrix) or run all targets locally.
const targets = process.env.RNW_COMPAT_RN
  ? [
      {
        name: `Expo ${process.env.RNW_COMPAT_EXPO} / RN ${process.env.RNW_COMPAT_RN}`,
        expo: process.env.RNW_COMPAT_EXPO || '58.0.0',
        rn: process.env.RNW_COMPAT_RN,
        react: process.env.RNW_COMPAT_REACT || '19.3.0',
        configPlugins: process.env.RNW_COMPAT_CONFIG_PLUGINS || '58.0.0',
      },
    ]
  : [
      { name: 'Expo 55 / RN 0.83', expo: '55.0.26', rn: '0.83.6', react: '19.2.0', configPlugins: '55.0.0' },
      { name: 'Expo 56 / RN 0.85', expo: '56.0.0', rn: '0.85.0', react: '19.2.0', configPlugins: '56.0.0' },
      { name: 'Expo 58 / RN 0.88', expo: '58.0.0', rn: '0.88.0', react: '19.3.0', configPlugins: '58.0.0' },
    ];

check(
  '@expo/config-plugins is a peerDependency (not version-pinned in direct dependencies)',
  Boolean(pkg.peerDependencies?.['@expo/config-plugins']) && !pkg.dependencies?.['@expo/config-plugins']
);
check(
  'expo and @expo/config-plugins are marked optional in peerDependenciesMeta',
  pkg.peerDependenciesMeta?.expo?.optional === true &&
    pkg.peerDependenciesMeta?.['@expo/config-plugins']?.optional === true
);

for (const t of targets) {
  check(
    `[${t.name}] satisfies react peerDep (${pkg.peerDependencies.react})`,
    satisfiesGte(t.react, pkg.peerDependencies.react)
  );
  check(
    `[${t.name}] satisfies react-native peerDep (${pkg.peerDependencies['react-native']})`,
    satisfiesGte(t.rn, pkg.peerDependencies['react-native'])
  );
  check(
    `[${t.name}] satisfies expo peerDep (${pkg.peerDependencies.expo})`,
    satisfiesGte(t.expo, pkg.peerDependencies.expo)
  );
  check(
    `[${t.name}] satisfies @expo/config-plugins peerDep (${pkg.peerDependencies['@expo/config-plugins']})`,
    satisfiesGte(t.configPlugins, pkg.peerDependencies['@expo/config-plugins'])
  );
}

// Config plugin Gradle patching across RN 0.83 / 0.85 / 0.88 templates
{
  const groovyUnversioned = `buildscript {\n  dependencies {\n    classpath('org.jetbrains.kotlin:kotlin-gradle-plugin')\n  }\n}`;
  const out1 = patchRootGradleKotlinSerialization(groovyUnversioned, false);
  check(
    'Gradle patch handles Expo 55 / RN 0.83 unversioned Groovy kotlin-gradle-plugin',
    out1.includes("classpath('org.jetbrains.kotlin:kotlin-serialization')")
  );
  check(
    'Gradle patch is idempotent on Groovy unversioned template',
    patchRootGradleKotlinSerialization(out1, false) === out1
  );

  const groovyVersioned = `buildscript {\n  dependencies {\n    classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:$kotlinVersion")\n  }\n}`;
  const out2 = patchRootGradleKotlinSerialization(groovyVersioned, false);
  check(
    'Gradle patch preserves :$kotlinVersion on versioned Groovy template',
    out2.includes('classpath("org.jetbrains.kotlin:kotlin-serialization:$kotlinVersion")')
  );

  const groovyNoParens = `buildscript {\n  dependencies {\n    classpath 'org.jetbrains.kotlin:kotlin-gradle-plugin:$kotlinVersion'\n  }\n}`;
  const outNoParens = patchRootGradleKotlinSerialization(groovyNoParens, false);
  check(
    'Gradle patch handles Groovy parentheseless classpath syntax',
    outNoParens.includes("classpath 'org.jetbrains.kotlin:kotlin-serialization:$kotlinVersion'")
  );

  const ktsVersioned = `buildscript {\n    dependencies {\n        classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.2.0")\n    }\n}`;
  const out3 = patchRootGradleKotlinSerialization(ktsVersioned, true);
  check(
    'Gradle patch handles Expo 58 / RN 0.88 Kotlin DSL build.gradle.kts with explicit version',
    out3.includes('classpath("org.jetbrains.kotlin:kotlin-serialization:2.2.0")')
  );
}

// Podfile platform floor checks across Expo 55-58 templates
{
  const expo55Podfile = `platform :ios, podfile_properties['ios.deploymentTarget'] || '15.1'\n`;
  check(
    'Podfile platform raises iOS 15.1 floor to 17.0',
    raisePodfilePlatform(expo55Podfile, '17.0').includes("platform :ios, '17.0'")
  );
  const expo58Podfile = `platform :ios, podfile_properties['ios.deploymentTarget'] || '18.0'\n`;
  check(
    'Podfile platform never downgrades Expo 58 iOS 18.0 floor',
    raisePodfilePlatform(expo58Podfile, '17.0') === expo58Podfile
  );
}

// Native build specs compatibility checks
{
  const gradle = readFileSync(resolve(pkgRoot, 'android/build.gradle'), 'utf8');
  check(
    'android/build.gradle keeps unpinned react-android & hermes-android for RN 0.81-0.88+',
    gradle.includes("'com.facebook.react:react-android'") &&
      gradle.includes("'com.facebook.react:hermes-android'")
  );
  check(
    'android/build.gradle reads compileSdkVersion dynamically from consuming rootProject',
    gradle.includes("rootProject.ext.has('compileSdkVersion')")
  );

  const podspec = readFileSync(resolve(pkgRoot, 'RNWidget.podspec'), 'utf8');
  const centerPodspec = readFileSync(resolve(pkgRoot, 'RNWidgetReactCenter.podspec'), 'utf8');
  check(
    'RNWidget.podspec reads version dynamically from package.json',
    podspec.includes('s.version          = package["version"]')
  );
  check(
    'RNWidgetReactCenter.podspec reads version dynamically from package.json',
    centerPodspec.includes('s.version          = package["version"]')
  );
  check(
    'RNWidget.podspec strips large Hermes xcframework blobs from preserve_paths',
    podspec.includes('"native/vendor/yoga/**/*"') && !podspec.includes('"native/vendor/**/*"')
  );
  check(
    'RNWidget.podspec reuses RN hermes-engine + React-jsi pods',
    podspec.includes('s.dependency "hermes-engine"') && podspec.includes('s.dependency "React-jsi"')
  );
  check('resolveHermesc resolves version-matched hermesc', resolveHermesc(root) != null);
}

if (failures > 0) {
  console.error(`\ncompat-matrix: ${failures} check(s) FAILED`);
  process.exit(1);
} else {
  console.log('\nAll Expo/RN compatibility matrix checks passed ✅');
}
