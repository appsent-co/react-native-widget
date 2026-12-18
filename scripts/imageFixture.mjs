// Side-effect-free producer for the Image node fixture, shared by the fixture
// generator (scripts/generate-fixtures.mjs) and the conformance test
// (test/conformance.test.mjs) so the golden protocol/fixtures/nodes/image.json
// is produced by identical code in both places.
//
// Renders a View containing a single static Image leaf through the reconciler,
// then lays it out with the same yoga engine the bundle uses. The `source` is an
// INLINE data-URI object (the canonical 16x16 PNG from the wire contract), so the
// fixture is self-contained and does NOT depend on the esbuild image-asset import
// (that import path is exercised by the bundle builds, not here). Everything is
// fixed constants — no Date, no random — so the wire shape is byte-stable across
// runs.

import { createElement } from 'react';

import { renderWidgetOnce } from '../packages/react-native-widget/src/reconciler/render.ts';
import { computeLayout } from '../packages/react-native-widget/src/layout/index.ts';
import { View } from '../packages/react-native-widget/src/authoring/components/View.tsx';
import { Image } from '../packages/react-native-widget/src/authoring/components/Image.tsx';
import { createYogaLayoutFn } from '../test/yogaExecutorNode.mjs';

/** The canonical test image from the wire contract: a 16x16 PNG, intrinsic
 *  width=16 height=16 scale=1, encoded as a data URI. Inline (not imported via
 *  esbuild) so the fixture is self-contained. */
export const IMAGE_SOURCE = {
  uri: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGN4INBAEmIY1TCqYfhqAAAEHHAQiQ2rOgAAAABJRU5ErkJggg==',
  width: 16,
  height: 16,
  scale: 1,
};
/** The cell the Image tree is laid out for. */
export const IMAGE_CELL = { width: 300, height: 200 };

export function buildImageTree() {
  const element = createElement(
    View,
    { style: { padding: 8, backgroundColor: '#0F172A' } },
    createElement(Image, {
      source: IMAGE_SOURCE,
      resizeMode: 'cover',
      // Explicit style width/height override the source's 16x16 display size,
      // so the leaf is laid out at 48x48 (proves style wins over intrinsic).
      style: { width: 48, height: 48 },
    })
  );
  const tree = renderWidgetOnce(element);
  computeLayout(tree, IMAGE_CELL.width, IMAGE_CELL.height, { engine: createYogaLayoutFn() });
  return tree;
}
