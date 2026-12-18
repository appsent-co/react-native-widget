// Exercise the tarball in a clean Expo app outside the workspace. Pass a new
// directory so prebuild cannot touch a developer's existing native projects.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../', import.meta.url));
if (!process.argv[2]) throw new Error('Provide a new directory outside the workspace');
const cwd = resolve(process.argv[2]);
mkdirSync(cwd);
const run = (cmd, args) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });
const archive = execFileSync('npm', ['pack', '--silent', '--pack-destination', cwd], {
  cwd: resolve(root, 'packages/react-native-widget'), encoding: 'utf8',
}).trim();
for (const file of ['index.js', 'App.tsx', 'WidgetPreview.tsx', 'app.json', 'babel.config.js',
  'metro.config.js', 'tsconfig.json', 'scripts/build-widget.mjs', 'widget', 'widget-previews']) {
  cpSync(resolve(root, 'example', file), resolve(cwd, file), {
    recursive: true, filter: path => !path.endsWith('/dist'),
  });
}
// Compile both static and configurable providers, including a Swift keyword.
const configPath = resolve(cwd, 'app.json');
const config = JSON.parse(readFileSync(configPath, 'utf8'));
const [, options] = config.expo.plugins.find(([name]) => name === '@appsent-co/react-native-widget');
options.widgets.find(widget => widget.name === 'weather').configParams = [
  { name: 'city', title: 'City', default: 'San Francisco' },
  { name: 'guard', title: 'Guard', type: 'boolean' },
];
writeFileSync(configPath, JSON.stringify(config, null, 2));
const pkg = JSON.parse(readFileSync(resolve(root, 'example/package.json'), 'utf8'));
pkg.dependencies['@appsent-co/react-native-widget'] = 'file:./' + archive;
writeFileSync(resolve(cwd, 'package.json'), JSON.stringify(pkg, null, 2));
run('npm', ['install', '--no-audit', '--no-fund']);
run('npx', ['expo', 'install', '--check']);
run('npx', ['tsc', '--noEmit']);
run('npm', ['run', 'build:widget', '--', '--hbc']);
assert.ok(readFileSync(resolve(cwd, 'widget/dist/widget.hbc')).length > 0, 'Hermes bytecode is missing');
const platform = process.argv[3] ?? 'all';
run('npx', ['expo', 'prebuild', '--no-install', '--platform', platform]);
const read = path => readFileSync(resolve(cwd, path), 'utf8');
if (platform !== 'ios') {
  assert.match(read('android/app/src/main/java/com/appsent/widgetexample/RnwWeatherWidgetProvider.kt'), /defaultConfig\(/);
  assert.match(read('android/build.gradle'), /org\.jetbrains\.kotlin:kotlin-serialization/);
  assert.doesNotMatch(read('android/settings.gradle'), /:react-native-widget/);
  assert.doesNotMatch(read('android/app/src/main/java/com/appsent/widgetexample/MainApplication.kt'), /RNWidgetReactPackage/);
}
if (platform !== 'android') {
  assert.match(read('targets/widget/index.swift'), /RNWSampleWidget/);
  assert.match(read('targets/widget/index.swift'), /RNWWeatherWidgetConfigIntent/);
}
