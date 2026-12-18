import {
  type ConfigPlugin, withAppBuildGradle, withMainApplication, withProjectBuildGradle, withSettingsGradle,
} from 'expo/config-plugins';
import type { ResolvedOpts } from './options';

const ANDROID_GRADLE_PROJECT = ':react-native-widget';
const ANDROID_PACKAGE_FQN = 'com.appsent.widget.RNWidgetReactPackage';

// Match the root Kotlin version and syntax, including versionless classpaths.
export function patchRootGradleKotlinSerialization(
  contents: string,
  _isKts: boolean
): string {
  if (contents.includes('kotlin-serialization')) return contents;
  // SDK 58 uses a ternary for optional kotlinVersion. Clone the entire
  // classpath expression so both branches select the same Kotlin version.
  const line = /^[ \t]*classpath\b[^\r\n]*org\.jetbrains\.kotlin:kotlin-gradle-plugin\b[^\r\n]*/m;
  return contents.replace(line, original => {
    const serialization = original.replaceAll('org.jetbrains.kotlin:kotlin-gradle-plugin',
      'org.jetbrains.kotlin:kotlin-serialization');
    return original + '\n' + serialization;
  });
}

export const withWidgetLinking: ConfigPlugin<ResolvedOpts> = (config, opts) => {
  config = withProjectBuildGradle(config, cfg => {
    const file = cfg.modResults;
    file.contents = patchRootGradleKotlinSerialization(file.contents, file.language === 'kt');
    return cfg;
  });

  // React Native already registers the package and Gradle project by default.
  if (!opts.androidNativeProjectPath) return config;

  config = withSettingsGradle(config, cfg => {
    const file = cfg.modResults;
    if (!file.contents.includes(ANDROID_GRADLE_PROJECT)) {
      const project = ANDROID_GRADLE_PROJECT;
      const dir = opts.androidNativeProjectPath;
      file.contents += file.language === 'kt'
        ? `\ninclude("${project}")\nproject("${project}").projectDir = File(rootProject.projectDir, "${dir}")\n`
        : `\ninclude '${project}'\nproject('${project}').projectDir = new File(rootProject.projectDir, '${dir}')\n`;
    }
    return cfg;
  });

  config = withAppBuildGradle(config, cfg => {
    const file = cfg.modResults;
    if (!file.contents.includes(ANDROID_GRADLE_PROJECT)) {
      const dependency = file.language === 'kt'
        ? `implementation(project("${ANDROID_GRADLE_PROJECT}"))`
        : `implementation project('${ANDROID_GRADLE_PROJECT}')`;
      file.contents = file.contents.replace(/dependencies\s*\{/, match => `${match}\n    ${dependency}`);
    }
    return cfg;
  });

  return withMainApplication(config, cfg => {
    const file = cfg.modResults;
    if (!file.contents.includes(ANDROID_PACKAGE_FQN)) {
      file.contents = file.language === 'kt'
        ? file.contents.replace(
            /PackageList\(this\)\.packages\b/,
            match => `${match}.apply { add(${ANDROID_PACKAGE_FQN}()) }`
          )
        : file.contents.replace(
            /new PackageList\(this\)\.getPackages\(\);/,
            match => `${match}\n          packages.add(new ${ANDROID_PACKAGE_FQN}());`
          );
    }
    return cfg;
  });
};
