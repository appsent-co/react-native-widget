// Exercise the exact snippets a reader copies, using the example's dependencies.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWidgetBundle } from './widgetSandbox.mjs';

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
const script = snippet(guide, 'build-widget.mjs');
const config = snippet(install, 'app.json');
const [, options] = JSON.parse(config).expo.plugins.find(([name]) => name === '@appsent-co/react-native-widget');
const widgetName = options.widgets[0].name;
for (const file of ['README.md', 'packages/react-native-widget/README.md']) {
  const text = read(file);
  for (const source of [widget, script, config]) {
    assert.ok(text.includes(source), file + ' differs from the getting started guide');
  }
}
assert.ok(read('docs/docs/intro.md').includes(widget));

const cwd = mkdtempSync(join(root, 'example/.docs-counter-'));
try {
  mkdirSync(join(cwd, 'widget'));
  writeFileSync(join(cwd, 'widget/index.tsx'), widget);
  writeFileSync(join(cwd, 'build-widget.mjs'), script);
  execFileSync(process.execPath, ['build-widget.mjs'], { cwd });
  const code = readFileSync(join(cwd, 'widget/dist/widget.bundle.js'), 'utf8');
  const render = state => {
    const { runtime } = runWidgetBundle(code);
    const result = runtime.render('{}', JSON.stringify({ widget: widgetName, width: 300, height: 155 }), state);
    assert.equal(result.error, null);
    return JSON.parse(result.treeJson)[0].children;
  };
  const [label, button] = render('{}');
  const text = node => node.children.map(child => child.text).join('');
  assert.equal(text(label), 'Count: 0');
  const { name, params } = button.props.action;
  const action = await runWidgetBundle(code).runtime.invokeAction(name, JSON.stringify(params), '{}');
  const { ok, state } = JSON.parse(action);
  assert.equal(ok, true);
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
  execFileSync(process.execPath, ['build-widget.mjs'], { cwd });
  const scoped = readFileSync(join(cwd, 'widget/dist/widget.bundle.js'), 'utf8');
  const favorite = (city, snapshot) => {
    const result = runWidgetBundle(scoped).runtime.render('{}',
      JSON.stringify({widget: 'weather', config: {city}}), JSON.stringify(snapshot));
    assert.equal(result.error, null);
    return JSON.parse(result.treeJson)[0];
  };
  const toggle = favorite('Paris', {}).props.action;
  const saved = JSON.parse(await runWidgetBundle(scoped).runtime.invokeAction(
    toggle.name, JSON.stringify(toggle.params), '{}'
  ));
  assert.equal(text(favorite('Paris', saved.state).children[0]), 'Unfavorite');
  assert.equal(text(favorite('Lyon', saved.state).children[0]), 'Favorite');
  console.log('PASS  shared storage guide typechecks and persists only the selected city');
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
