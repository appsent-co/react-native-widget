// Proves the "standard JS image import" contract: `import logo from './x.png'`
// yields the LOCKED source object `{ uri, width, height, scale }`. This is the
// esbuild `imageAssetPlugin` (added to bundleOptions in build-widget-bundle.mjs)
// that EVERY build path shares — root build, example build, headless test,
// conformance, fixture generator. We bundle a tiny temp entry that imports the
// canonical 16x16 PNG fixture, eval the output in a bare `vm` sandbox the same
// way headless.test.mjs does, and assert the captured value deep-equals the
// contract object. Bundling (not a unit call) is what exercises onResolve/onLoad
// exactly as the real builds do.

import assert from 'node:assert/strict';
import { build } from 'esbuild';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { writeFileSync, rmSync } from 'node:fs';
import { bundleOptions, imageDimensions } from '../scripts/build-widget-bundle.mjs';

assert.throws(() => imageDimensions(Buffer.from('bad'), 'invalid.jpg'), /invalid\.jpg/);
assert.throws(() => imageDimensions(Buffer.from('<svg width="1" height="1"/>'), 'unsupported.svg'), /unsupported\.svg/);
const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
assert.deepEqual(imageDimensions(gif, 'pixel.gif'), { width: 1, height: 1 });

let failures = 0;
function check(label, cond) {
  // eslint-disable-next-line no-console
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`);
  if (!cond) failures++;
}

const here = dirname(fileURLToPath(import.meta.url));
// The canonical 16x16 / scale-1 PNG fixture (79 bytes) materialized from the
// contract base64. Absolute path so the temp entry resolves it regardless of cwd.
const dotPng = resolve(here, 'fixtures/img/dot.png');

// The exact source object the plugin must emit for dot.png (see LOCKED contract).
const EXPECTED = {
  uri:
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGN4INBAEmIY1TCqYfhqAAAEHHAQiQ2rOgAAAABJRU5ErkJggg==',
  width: 16,
  height: 16,
  scale: 1,
};

// 1. Write a tiny temp entry that imports the asset and parks it on a global the
//    sandbox can read after eval. Kept next to the fixture so esbuild's import
//    resolution (relative path) mirrors a real `import logo from './logo.png'`.
const tmpEntry = resolve(here, '__image_import_entry.mjs');
writeFileSync(
  tmpEntry,
  `import img from ${JSON.stringify(dotPng)};\nglobalThis.__IMG__ = img;\n`
);

try {
  // 2. Bundle with the shared bundleOptions so imageAssetPlugin runs (the same
  //    plugin chain the real builds use). In-memory output (write:false).
  const result = await build(bundleOptions({ entryPoints: [tmpEntry], write: false }));
  // No patchHermesInterop here: this entry is a pure-data `export default {...}`
  // with no React CJS named-export interop, so esbuild emits no `__copyProps`
  // loop for that patch to rewrite (it would throw on the missing helper).
  const code = result.outputFiles[0].text;

  // 3. Evaluate in a bare ECMAScript-only sandbox (Hermes-like), like the
  //    headless test — no Node/DOM globals needed for a pure data import.
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'image-import.bundle.js' });

  check('bundle eval did not error', true); // reaching here means no throw
  check('__IMG__ captured on global', sandbox.__IMG__ != null && typeof sandbox.__IMG__ === 'object');

  const img = sandbox.__IMG__ ?? {};
  check('source.uri matches the contract data URI', img.uri === EXPECTED.uri);
  check('source.width is intrinsic 16', img.width === EXPECTED.width);
  check('source.height is intrinsic 16', img.height === EXPECTED.height);
  check('source.scale defaults to 1', img.scale === EXPECTED.scale);
  check(
    'source deep-equals the locked {uri,width,height,scale} object',
    JSON.stringify(img) === JSON.stringify(EXPECTED)
  );
} finally {
  // 4. Always clean up the temp entry.
  rmSync(tmpEntry, { force: true });
}

if (failures > 0) {
  // eslint-disable-next-line no-console
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
} else {
  // eslint-disable-next-line no-console
  console.log('\nAll image-import checks passed ✅');
  process.exit(0);
}
