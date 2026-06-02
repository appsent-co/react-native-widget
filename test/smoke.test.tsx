// Phase 0 smoke test. Proves the reconciler core produces a correct, plain-JSON
// serialized widget tree in bare Node — no native code, no Hermes. Run: pnpm test
import { createElement } from 'react';
import { renderWidgetOnce, View, Text } from '../src/index';
import type { SerializedElement, SerializedNode } from '../src/types';

let failures = 0;
function check(label: string, cond: boolean): void {
  // eslint-disable-next-line no-console
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`);
  if (!cond) failures++;
}

function asEl(node: SerializedNode | undefined): SerializedElement {
  if (!node || node.kind !== 'element') {
    throw new Error(`expected element node, got ${JSON.stringify(node)}`);
  }
  return node;
}

// --- 1. Structure: nested Views + Text, props, text children -----------------
function Counter({ count }: { count: number }) {
  return (
    <View style={{ padding: 16, gap: 8 }}>
      <Text>{`Count: ${count}`}</Text>
      <View style={{ flexDirection: 'row', gap: 4 }}>
        <Text>A</Text>
        <Text>B</Text>
      </View>
    </View>
  );
}

const tree = renderWidgetOnce(<Counter count={3} />);
// eslint-disable-next-line no-console
console.log('\nserialized tree:\n' + JSON.stringify(tree, null, 2) + '\n');

check('one root node', tree.length === 1);
const root = asEl(tree[0]);
check('root is a View', root.type === 'View');
check('root keeps style.padding', (root.props.style as any)?.padding === 16);
check('root keeps style.gap', (root.props.style as any)?.gap === 8);
check('root has 2 children', root.children.length === 2);

const label = asEl(root.children[0]);
check('first child is Text', label.type === 'Text');
check('Text has one child', label.children.length === 1);
check(
  'Text child is interpolated text',
  label.children[0]?.kind === 'text' &&
    label.children[0].text === 'Count: 3'
);

const row = asEl(root.children[1]);
check('second child is a row View', row.type === 'View');
check('row flexDirection preserved', (row.props.style as any)?.flexDirection === 'row');
check('row has 2 Text children', row.children.length === 2);
function textOf(node: SerializedNode | undefined): string | undefined {
  const el = asEl(node);
  const child = el.children[0];
  return child?.kind === 'text' ? child.text : undefined;
}
check(
  'row children texts are A and B',
  textOf(row.children[0]) === 'A' && textOf(row.children[1]) === 'B'
);

// --- 2. Function props dropped, action descriptors kept ----------------------
const noop = () => {};
// Built via createElement so we can attach arbitrary props (onPress/action)
// that the typed View component intentionally doesn't expose yet — the point is
// to exercise the serializer's prop handling directly.
const t2 = renderWidgetOnce(
  createElement(
    'View',
    { onPress: noop, action: { name: 'Inc', params: { amount: 1 } } },
    createElement(Text, null, 'x')
  )
);
const el2 = asEl(t2[0]);
check('function prop dropped', !('onPress' in el2.props));
check(
  'action descriptor kept',
  (el2.props.action as any)?.name === 'Inc' &&
    (el2.props.action as any)?.params?.amount === 1
);

// --- 3. Falsy children are skipped -------------------------------------------
const t3 = renderWidgetOnce(
  <View>
    {false}
    {null}
    {undefined}
    <Text>ok</Text>
  </View>
);
check('falsy children skipped', asEl(t3[0]).children.length === 1);

// --- 4. Conditional + list reconciliation ------------------------------------
function ListWidget({ items }: { items: string[] }) {
  return (
    <View>
      {items.map((it) => (
        <Text key={it}>{it}</Text>
      ))}
    </View>
  );
}
const t4 = renderWidgetOnce(<ListWidget items={['one', 'two', 'three']} />);
check('mapped list renders all items', asEl(t4[0]).children.length === 3);

// --- 5. Determinism: same input -> identical serialized output ---------------
const a = renderWidgetOnce(<Counter count={1} />);
const b = renderWidgetOnce(<Counter count={1} />);
check('deterministic tags across renders', JSON.stringify(a) === JSON.stringify(b));

// --- 6. Tags are unique within a render --------------------------------------
const collected: number[] = [];
(function walk(nodes: SerializedNode[]) {
  for (const n of nodes) {
    collected.push(n.tag);
    if (n.kind === 'element') walk(n.children);
  }
})(tree);
check('tags unique within a render', new Set(collected).size === collected.length);

// --- report ------------------------------------------------------------------
if (failures > 0) {
  // eslint-disable-next-line no-console
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
} else {
  // eslint-disable-next-line no-console
  console.log('\nAll checks passed ✅');
}
