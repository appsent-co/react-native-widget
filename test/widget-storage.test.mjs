// Test the published entry points. Only the native module and OS events are simulated.
import assert from 'node:assert/strict';
import {buildSync} from 'esbuild';
import {createRequire} from 'node:module';
import {setImmediate as tick} from 'node:timers/promises';
import * as widget from '../packages/react-native-widget/dist/index.js';

const require = createRequire(import.meta.url);
const code = buildSync({
  entryPoints: ['packages/react-native-widget/dist/app.js'],
  bundle: true, platform: 'node', write: false, external: ['react-native'],
}).outputFiles[0].text;

function app(os) {
  const state = {legacy: 4};
  const assets = new Set();
  let signal, lifecycle;
  const native = {
    getWidgetState: () => JSON.stringify(state),
    async compareAndRemoveWidgetState(key, expected) {
      if (JSON.stringify(state[key]) !== expected) return false;
      delete state[key];
      return true;
    },
    async mergeWidgetStateAsync(kind, json) {
      await tick();
      for (const [key, value] of Object.entries(JSON.parse(json))) {
        if (value === null) delete state[key];
        else state[key] = value;
      }
      signal?.();
    },
    async getWidgetAsset(name) { return assets.has(name) ? 'file:///' + name : null; },
    async saveWidgetAsset(name) { assets.add(name); },
    async removeWidgetAsset(name) { assets.delete(name); },
  };
  const emitter = {};
  const rn = {
    Platform: {OS: os},
    TurboModuleRegistry: {
      get(name) { assert.equal(name, 'ReactWidgetCenter'); return native; },
      getEnforcing(name) { assert.equal(name, 'RNWidgetStorageEvents'); return emitter; },
    },
    NativeEventEmitter: class {
      constructor(mod) { assert.equal(mod, os === 'ios' ? emitter : native); }
      addListener(name, fn) {
        assert.equal(name, 'RNWidgetStorageChanged');
        assert.equal(signal, undefined);
        signal = fn;
        return {remove() { signal = undefined; }};
      }
    },
    AppState: {addEventListener(name, fn) {
      assert.equal(name, 'change');
      lifecycle = fn;
      return {remove() { lifecycle = undefined; }};
    }},
  };
  const module = {exports:{}};
  new Function('module', 'exports', 'require', code)(module, module.exports, id => id === 'react-native' ? rn : require(id));
  return {api: module.exports, state, signal: () => signal?.(), resume: () => lifecycle?.('active'),
    stopped: () => !signal && !lifecycle};
}

const scoped = widget.createWidgetStorage('weather', 'Paris');
widget.defineAction('tap', async () => {
  scoped.set('count', scoped.get('count', 0) + 1);
  scoped.remove('favorite');
});
widget.defineAction('abort', () => {
  scoped.set('count', 0);
  throw Error('discard');
});

for (const os of ['ios', 'android']) {
  const {api, state, signal, resume, stopped} = app(os);
  state.pending = {action: 'done'};
  assert.equal(await api.compareAndRemoveWidgetState('pending', {action: 'skip'}), false);
  assert.equal(await api.compareAndRemoveWidgetState('pending', {action: 'done'}), true);
  assert.equal(await api.compareAndRemoveWidgetState('pending', {action: 'done'}), false);
  await assert.rejects(api.compareAndRemoveWidgetState('pending', undefined), TypeError);
  const paris = api.createWidgetStore('weather', 'Paris');
  await paris.merge({pending: 'done'});
  assert.equal(await paris.compareAndRemove('pending', 'done'), true);
  assert.equal(paris.get().pending, undefined);
  const lyon = api.createWidgetStore('weather', 'Lyon');
  const weather = api.createWidgetStore('weather');
  assert.throws(() => api.createWidgetStore('weather', ''));
  assert.throws(() => widget.createWidgetStorage(' '));
  await weather.merge({count:30});
  await paris.merge({count:0, favorite:false});
  await lyon.merge({count:4});
  const seen = [], all = [];
  const stop = paris.subscribe(s => seen.push(s));
  const stopAll = api.subscribeWidgetState(s => all.push(s));
  await lyon.merge({count:5});
  signal();
  assert.deepEqual(seen, [{count:0, favorite:false}]);
  assert.equal(all.length, 2);
  const invoke = async name => JSON.parse(await widget.invokeAction(name, '{}', JSON.stringify(state)));
  const tap = async () => {
    const result = await invoke('tap');
    assert.ok(result.ok);
    for (const key of Object.keys(state)) delete state[key];
    Object.assign(state, result.state);
  };
  await tap();
  signal();
  assert.deepEqual(seen.at(-1), {count:1});
  await tap();
  resume();
  resume();
  assert.deepEqual(seen.at(-1), {count:2});
  assert.equal(seen.length, 3);
  assert.equal((await invoke('abort')).state, undefined);
  assert.equal(weather.get().count, 30);
  assert.equal(lyon.get().count, 5);
  assert.equal(state.legacy, 4);
  stop();
  stop();
  assert.ok(!stopped());
  stopAll();
  assert.ok(stopped());
  assert.throws(() => paris.subscribe(() => { throw Error('initial'); }));
  assert.ok(stopped());

  const tamper = paris.subscribe(s => { s.count = -1; });
  const snapshots = [];
  const follow = paris.subscribe(s => snapshots.push(s.count));
  await paris.merge({temperature:18});
  assert.deepEqual(snapshots, [2,2]);
  await paris.merge({temperature:null});
  tamper();
  follow();

  const a = api.createWidgetStore('a/b', 'c');
  const b = api.createWidgetStore('a', 'b/c');
  await a.merge({['__proto__']:42, value:'one'});
  await b.merge({value:'two'});
  await a.merge({value:null});
  assert.deepEqual(a.get(), {['__proto__']:42});
  assert.deepEqual(b.get(), {value:'two'});

  const exported = [], errors = [];
  let fail = true;
  const adapter = api.createWidgetStorageAdapter(paris, {
    async read() {
      await tap(); // The widget wrote a newer count while the app read its database.
      return {count:99, forecast:'snow'};
    },
    async write(snapshot) {
      if (fail) { fail = false; throw Error('disk full'); }
      await tick();
      exported.push(snapshot.count);
    },
  });
  await adapter.pull();
  assert.deepEqual(paris.get(), {count:3, forecast:'snow'});
  const unsubscribe = adapter.subscribe(error => errors.push(error.message));
  await paris.merge({count:4});
  await paris.merge({count:5});
  await adapter.push();
  unsubscribe();
  await paris.merge({count:6});
  assert.deepEqual(errors, ['disk full']);
  assert.deepEqual(exported, [4,5,5]);
  assert.ok(stopped());
  const patch = api.createWidgetStorageAdapter(paris, {
    read: () => ({forecast:null, count:6}), write() {},
  });
  await patch.pull();
  assert.deepEqual(paris.get(), {count:6});
  const malformed = api.createWidgetStorageAdapter(paris, {read: () => [], write() {}});
  await assert.rejects(malformed.pull(), /JSON object/);
  assert.equal(paris.get().count, 6);

  for (const name of ['', '../photo', 'a/b', '.hidden', 'a b', 'a%20', 'logo.png\n', 'a'.repeat(129)]) {
    assert.throws(() => widget.widgetAssetUri(name));
    await assert.rejects(api.saveWidgetAsset(name, 'file:///tmp/a'));
  }
  const uri = await api.saveWidgetAsset('logo.png', 'file:///tmp/a');
  assert.equal(uri, widget.widgetAssetUri('logo.png'));
  assert.equal(uri, 'widget-asset://logo.png');
  assert.equal(await api.getWidgetAsset('logo.png'), 'file:///logo.png');
  await api.removeWidgetAsset('logo.png');
  assert.equal(await api.getWidgetAsset('logo.png'), null);
  console.log('PASS ', os, 'storage scopes, actions, subscriptions, adapter and asset API');
}
