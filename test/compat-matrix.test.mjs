// Check the actual SDK versions in the example. Native CI separately installs
// the packed library and builds that example on each platform.
import { satisfies } from 'semver';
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

const pkg = JSON.parse(readFileSync(resolve(pkgRoot, 'package.json'), 'utf8'));

const example = createRequire(resolve(root, 'example/package.json'));
const expo = example('expo/package.json');
const bundled = JSON.parse(readFileSync(
  resolve(dirname(example.resolve('expo/package.json')), 'bundledNativeModules.json'), 'utf8'
));
const rn = example('react-native/package.json');
const react = example('react/package.json');
const reconciler = createRequire(resolve(pkgRoot, 'package.json'))('react-reconciler/package.json');
check('Example targets stable Expo 58', satisfies(expo.version, '58.x'));
for (const dep of [expo, rn, react]) {
  check(`${dep.name} ${dep.version} satisfies the published peer range`,
    satisfies(dep.version, pkg.peerDependencies[dep.name]));
  if (dep !== expo) {
    check(`${dep.name} matches Expo ${expo.version}`, satisfies(dep.version, bundled[dep.name]));
  }
}
for (const renderer of [rn, reconciler]) {
  check(`${renderer.name} ${renderer.version} supports React ${react.version}`,
    satisfies(react.version, renderer.peerDependencies.react));
}
check('Config plugin uses the host Expo config API', !pkg.dependencies['@expo/config-plugins'] &&
  !pkg.peerDependencies['@expo/config-plugins']);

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
    raisePodfilePlatform(expo55Podfile, '17.0') === expo55Podfile.replace('15.1', '17.0')
  );
  const higher = "  platform :ios, '17.10.1' # Keep this comment";
  check('Podfile preserves multi-digit versions', raisePodfilePlatform(higher, '17.2') === higher);
  check('Podfile raises only the version literal', raisePodfilePlatform(higher, '17.10.2') === higher.replace('17.10.1', '17.10.2'));
  check('Podfile ignores comments', raisePodfilePlatform('# ' + higher, '18.0') === '# ' + higher);
  const expo58Podfile = `platform :ios, podfile_properties['ios.deploymentTarget'] || '18.0'\n`;
  check(
    'Podfile platform never downgrades custom iOS 18.0 floor',
    raisePodfilePlatform(expo58Podfile, '17.0') === expo58Podfile
  );
}

// Native build specs compatibility checks
{
  const gradle = readFileSync(resolve(pkgRoot, 'android/build.gradle'), 'utf8');
  check(
    'android/build.gradle keeps unpinned react-android & hermes-android for the consuming app',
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
    'RNWidget.podspec uses the matching Yoga pod without compiling a second copy',
    podspec.includes('s.dependency "Yoga"') && !podspec.includes('native/vendor/')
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
  console.log('\nExpo dependency and template checks passed ✅');
}
