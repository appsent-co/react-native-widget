// Exercise the exact snippets a reader copies, using the example's dependencies.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWidgetBundle, storageJSON, widgetBundleFromSource } from '../packages/react-native-widget/testing.mjs';
import { buildWidgetBundle, HBC_MAGIC } from '../packages/react-native-widget/bundler.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = file => readFileSync(join(root, file), 'utf8');
const guide = read('docs/docs/getting-started/your-first-widget.md');
const install = read('docs/docs/getting-started/installation.md');
function snippet(page, file) {
  const block = page.split('title="' + file + '"\n')[1];
  assert.ok(block, 'Missing code block for ' + file);
  return block.split('\n```')[0];
}
const widget = snippet(guide, 'widget/index.tsx');
const cli = [join(root, 'packages/react-native-widget/cli.mjs'), 'build'];
const config = snippet(install, 'app.json');
const [, options] = JSON.parse(config).expo.plugins.find(([name]) => name === '@appsent-co/react-native-widget');
const widgetName = options.widgets[0].name;
for (const file of ['README.md', 'packages/react-native-widget/README.md']) {
  const text = read(file);
  for (const source of [widget, config]) {
    assert.ok(text.includes(source), file + ' differs from the getting started guide');
  }
}
assert.ok(read('docs/docs/intro.md').includes(widget));

const cwd = mkdtempSync(join(root, 'example/.docs-counter-'));
try {
  mkdirSync(join(cwd, 'widget'));
  writeFileSync(join(cwd, 'widget/index.tsx'), widget);
  writeFileSync(join(cwd, 'app.json'), config);
  execFileSync(process.execPath, [...cli, '--check'], { cwd });
  assert.throws(() => readFileSync(join(cwd, 'widget/dist/widget.bundle.js')), { code: 'ENOENT' });
  execFileSync(process.execPath, cli, { cwd });
  const bundle = loadWidgetBundle(join(cwd, 'widget/dist/widget.bundle.js'));
  const render = storage => bundle.render(widgetName, { width: 300, height: 155, storage })[0].children;
  const magic = readFileSync(join(cwd, 'widget/dist/widget.hbc')).subarray(0, HBC_MAGIC.length);
  assert.ok(magic.equals(HBC_MAGIC));
  const [label, button] = render('{}');
  const text = node => node.children.map(child => child.text).join('');
  assert.equal(text(label), 'Count: 0');
  const { name, params } = button.props.action;
  const { state } = await bundle.invokeAction(name, params);
  assert.equal(text(render(JSON.stringify(state))[0]), 'Count: 1');
  console.log('PASS  README and docs counter builds, renders and handles a tap in a fresh runtime');

  const storage = read('docs/docs/data/shared-storage.md');
  mkdirSync(join(cwd, 'app'));
  for (const file of ['widget/Favorite.tsx', 'widget/Avatar.tsx', 'app/forecast.ts',
    'app/persistence.ts', 'app/avatar.ts']) {
    writeFileSync(join(cwd, file), snippet(storage, file));
  }
  writeFileSync(join(cwd, 'widget/index.tsx'), `
    import {registerWidget} from '@appsent-co/react-native-widget/headless';
    import {Favorite} from './Favorite';
    import {Avatar} from './Avatar';
    registerWidget(Favorite, 'weather');
    registerWidget(Avatar, 'profile');
  `);
  writeFileSync(join(cwd, 'tsconfig.json'), JSON.stringify({
    extends: '../tsconfig.json', include: ['widget', 'app'],
  }));
  execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '--noEmit'], {
    cwd, stdio: 'inherit',
  });
  execFileSync(process.execPath, cli, { cwd });
  const scoped = loadWidgetBundle(join(cwd, 'widget/dist/widget.bundle.js'));
  const favorite = (city, storage) => scoped.render('weather', { config: { city }, storage })[0];
  const snapshot = storageJSON('weather', { favorite: true }, 'Paris');
  assert.equal(text(favorite('Paris', snapshot).children[0]), 'Unfavorite');
  const toggle = favorite('Paris', {}).props.action;
  const saved = await scoped.invokeAction(toggle.name, toggle.params);
  assert.equal(text(favorite('Paris', saved.state).children[0]), 'Unfavorite');
  assert.equal(text(favorite('Lyon', saved.state).children[0]), 'Favorite');
  console.log('PASS  shared storage guide typechecks and persists only the selected city');
  const entry = join(cwd, 'widget/index.tsx');
  const check = widgets => buildWidgetBundle({ projectRoot: cwd, check: true, widgets });
  for (const path of ['react-native', '@appsent-co/react-native-widget/app']) {
    writeFileSync(entry, "import '" + path + "';");
    await assert.rejects(check(), /index.tsx.*external import/);
  }
  writeFileSync(join(cwd, 'widget/icon.gif'), Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'));
  writeFileSync(entry, `
    import icon from './icon.gif';
    globalThis.icon = icon;
    import {registerWidget} from '@appsent-co/react-native-widget/headless';
    import {Text, useWidgetFamily, useColorScheme} from '@appsent-co/react-native-widget';
    function Card({line}) {
      if (Intl.PluralRules) throw new Error('Unexpected Intl');
      if (useWidgetFamily() === 'systemLarge' && useColorScheme() === 'dark') throw new Error('dark only');
      return <Text style={{textDecorationLine:line}}>A<Text style={{textDecorationLine:'none'}}>B</Text>C</Text>
    }
    registerWidget(Card, 'card');
  `);
  const { code, imageBytes } = await check();
  assert.ok(imageBytes > 0);
  await assert.rejects(buildWidgetBundle({ projectRoot: cwd, check: true, maxImageBytes: imageBytes - 1 }),
    /Widget images use/);
  await assert.rejects(check([{ name: 'missing' }]), /missing/);
  await assert.rejects(check([{ name: 'card', families: ['systemMedium', 'systemLarge'] }]), /systemLarge dark.*dark only/);
  const card = widgetBundleFromSource(code);
  const draw = line => card.render('card', { width: 180, height: 72, props: { line } })[0];
  for (const line of ['underline', 'line-through', 'underline line-through']) {
    const node = draw(line);
    assert.deepEqual(node.layout, draw(undefined).layout);
    assert.deepEqual(node.props.textRuns.map(run => run.style.textDecorationLine), [line, 'none', line]);
  }
  console.log('PASS  bundle checks, inherited decorations and unchanged frames');
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
