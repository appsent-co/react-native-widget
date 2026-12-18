// Side-effect-free producer for the Timer node fixture, shared by the fixture
// generator (scripts/generate-fixtures.mjs) and the conformance test
// (test/conformance.test.mjs) so the golden protocol/fixtures/nodes/timer.json
// is produced by identical code in both places.
//
// Renders a View containing a countdown Timer (`to`) and a count-up Timer
// (`from`) through the reconciler, then lays it out with the same yoga engine
// the bundle uses. The epoch endpoints are fixed constants (no Date, no random)
// so the wire shape is byte-stable across runs.

import { createElement } from 'react';

import { renderWidgetOnce } from '../packages/react-native-widget/src/reconciler/render.ts';
import { computeLayout } from '../packages/react-native-widget/src/layout/index.ts';
import { View } from '../packages/react-native-widget/src/authoring/components/View.tsx';
import { Timer } from '../packages/react-native-widget/src/authoring/components/Timer.tsx';
import { createYogaLayoutFn } from '../test/yogaExecutorNode.mjs';

/** Countdown target (epoch ms) — what `to` counts down to. */
export const TIMER_TO = 1_750_000_060_000;
/** Count-up origin (epoch ms) — what `from` counts up from. */
export const TIMER_FROM = 1_750_000_000_000;
/** The cell the Timer tree is laid out for. */
export const TIMER_CELL = { width: 300, height: 200 };

export function buildTimerTree() {
  const element = createElement(
    View,
    { style: { padding: 8, backgroundColor: '#0F172A' } },
    createElement(Timer, {
      to: TIMER_TO,
      style: { fontSize: 24, color: '#F8FAFC' },
    }),
    createElement(Timer, {
      from: TIMER_FROM,
      style: { fontSize: 16, color: '#93C5FD' },
    })
  );
  const tree = renderWidgetOnce(element);
  computeLayout(tree, TIMER_CELL.width, TIMER_CELL.height, { engine: createYogaLayoutFn() });
  return tree;
}
