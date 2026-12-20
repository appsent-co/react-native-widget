import assert from 'node:assert/strict';
import { layoutTree, androidBitmapBudget } from '../packages/react-native-widget/testing.mjs';

const text = { kind: 'element', tag: 1, type: 'Text', props: {textRuns: []},
  children: [{ kind: 'text', tag: 2, text: 'Example' }] };
layoutTree([text], 360, 340, {
  textMeasurer(metrics) {
    assert.equal(metrics.text, 'Example');
    return {width: 300, height: 34};
  },
});
assert.equal(text.layout.height, 34);
const image = (tag, width, height) => ({ tag, type: 'Image', layout: {width, height} });
const images = [image(3, 209, 209), image(4, 30, 25)];
const texts = Array.from({length: 12}, (_, index) => ({...text, tag: index + 5}));
const budget = pictures => androidBitmapBudget([...texts, ...pictures], {sizes: 4, appearances: 2});
const result = budget(images);
assert.equal(result.bytes, 65536);
assert.equal(result.texts.length, 12);
assert.equal(result.images[1].bytes, 3000);
assert.deepEqual(result.images, budget(images.reverse()).images.reverse());
assert.ok([...result.texts, ...result.images].reduce((sum, item) => sum + item.bytes, 0) <= result.bytes);

// Pixel 8, 4 sizes, both appearances, twelve 166 × 44 dp labels.
const stress = androidBitmapBudget(texts.map(t => ({ ...t, layout: {width: 166, height: 44} })), {
  density: 2.625, sizes: 4, appearances: 2, screenPixels: 1080 * 2400,
});
assert.equal(stress.texts.filter(t => t.shared).length, 9);
assert.ok(stress.texts.filter(t => t.shared).reduce((sum, t) => sum + t.bytes, 0) <= stress.sharedBytes);
assert.ok(stress.texts.filter(t => !t.shared).every(t => t.bytes > 14000));
