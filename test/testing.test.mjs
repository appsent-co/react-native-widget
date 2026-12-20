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

// Exercise the same component descriptors across serialization and measurement.
const { serializeNode } = await import('../packages/react-native-widget/dist/reconciler/serialize.js');
const { computeLayout } = await import('../packages/react-native-widget/dist/layout/index.js');
const element = (tag, type, props, ...children) => ({ kind: 'element', tag, type, props, children });
const raw = (tag, text) => ({ kind: 'text', tag, text });
const source = element(1, 'CustomContainer', {},
  element(2, 'Text', { style: { fontSize: 16, textDecorationLine: 'underline' }, numberOfLines: 2 },
    raw(3, 'Hello '), element(4, 'Text', { style: { textDecorationLine: 'none' } }, raw(5, '🧹'))),
  element(6, 'Image', { source: { width: 80, height: 40, scale: 2 }, style: { width: 24 } }),
  element(7, 'Timer', {}),
  element(8, 'Image', { source: 'file:///test.png' })
);
const snapshot = serializeNode(source);
const [label, , , icon] = snapshot.children;
assert.deepEqual(icon.props.source, { uri: 'file:///test.png' });
assert.equal(source.children[3].props.source, 'file:///test.png');
assert.equal(source.children[0].props.textRuns, undefined);
const expected = JSON.stringify(snapshot);
computeLayout([snapshot], 300, 155, {
  supportsTextMeasurement: true,
  engine({ nodes }) {
    assert.equal(nodes.length, 6);
    const [, container, rich, picture, timer] = nodes;
    assert.deepEqual(container.children, [2, 3, 4, 5]);
    assert.deepEqual(rich.children, []);
    assert.equal(rich.textMeasure.text, 'Hello 🧹');
    assert.equal(rich.textMeasure.textRunsJSON, JSON.stringify(label.props.textRuns));
    assert.equal(rich.textMeasure.fontScale, 1.5);
    assert.equal(rich.textMeasure.numberOfLines, 2);
    assert.equal(picture.style.width, 24);
    assert.equal(picture.style.height, 20);
    assert.equal(timer.textMeasure.text, '00:00:00');
    return nodes.map((_, left) => ({ left, top: 0, width: 20, height: 10 }));
  },
}, 1.5);
assert.equal(label.layout.left, 2);
assert.equal(label.children[1].layout, undefined);
assert.equal(JSON.stringify(snapshot, (key, value) => key === 'layout' ? undefined : value), expected);
console.log('PASS  shadow nodes preserve inline runs, intrinsic sizes, timers and custom containers');
