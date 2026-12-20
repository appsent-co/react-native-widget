// Smoke test: the reconciler core produces a correct, plain-JSON serialized
// widget tree in bare Node — no native code, no Hermes. Run: pnpm test
import { Component, createElement } from 'react';
import { resolveColor } from '../packages/react-native-widget/src/reconciler/resolveStyle';
import { styleToYoga } from '../packages/react-native-widget/src/layout/style';
import { useWidgetContext, registerWidget, renderRegisteredWidget, renderWidgetOnce, View, Text, Image } from '../packages/react-native-widget/src/index';
import type { SerializedElement, SerializedNode } from '../packages/react-native-widget/src/reconciler/types';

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

// Structure: nested Views + Text, props, text children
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

registerWidget(() => {
  const {platform, osVersion} = useWidgetContext();
  return <Text accessibilityHidden>{platform + '/' + osVersion}</Text>;
}, 'platform-test');
const platformTree = renderRegisteredWidget('{}', '{"widget":"platform-test","platform":"android","osVersion":"15"}');
const platformLabel = asEl(JSON.parse(platformTree)[0]);
check('native platform and decorative text', platformLabel.props.accessibilityHidden === true &&
  JSON.stringify(platformLabel.children).includes('android/15'));

// A standalone caller can supply layout without installing a Hermes host.
registerWidget(() => <View />, 'standalone');
const standalone = renderRegisteredWidget(
  '{}',
  '{"widget":"standalone","width":90,"height":60}',
  undefined,
  undefined,
  {
    engine: ({ nodes, width, height }) =>
      nodes.map(() => ({ left: 0, top: 0, width: Number(width), height: Number(height) })),
  }
);
check('standalone layout uses the supplied engine', JSON.parse(standalone)[0].layout.width === 90);
check('standalone render creates no widget global', !('__RNWidget' in globalThis));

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

check('inherited names are invalid colors', resolveColor('constructor') === undefined);
check('inherited names are invalid Yoga enums', styleToYoga({ alignItems: 'constructor' }).alignItems === undefined);

// Function props dropped, action descriptors kept
const noop = () => {};
// Built via createElement so we can attach arbitrary props (onPress/action) that
// the typed View component does not expose, exercising the serializer's prop
// handling directly.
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

// Falsy children are skipped
const t3 = renderWidgetOnce(
  <View>
    {false}
    {null}
    {undefined}
    <Text>ok</Text>
  </View>
);
check('falsy children skipped', asEl(t3[0]).children.length === 1);

// Conditional + list reconciliation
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

// Image serializes per the locked wire contract: a measured leaf carrying the
// `source` object (data URI + intrinsic px + scale) + resizeMode, no children.
// `style.width/height` override the display size; both pass through untouched.
const DOT_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGN4INBAEmIY1TCqYfhqAAAEHHAQiQ2rOgAAAABJRU5ErkJggg==';
const t5 = renderWidgetOnce(
  <View>
    <Image
      source={{ uri: DOT_URI, width: 16, height: 16, scale: 1 }}
      resizeMode="cover"
      style={{ width: 48, height: 48 }}
    />
  </View>
);
const img = asEl(asEl(t5[0]).children[0]);
check('Image node type is Image', img.type === 'Image');
check(
  'Image source.uri is the data URI',
  typeof (img.props.source as any)?.uri === 'string' &&
    (img.props.source as any).uri.startsWith('data:image/png;base64,')
);
check('Image source.width is intrinsic 16', (img.props.source as any)?.width === 16);
check('Image resizeMode preserved', (img.props as any).resizeMode === 'cover');
check('Image style.width override preserved', (img.props.style as any)?.width === 48);
check('Image is a leaf (no children)', img.children.length === 0);

// A serialization error occurs after commit. The component must still unmount.
let cleanupRan = false;
class InvalidStyle extends Component {
  componentWillUnmount() {
    cleanupRan = true;
  }

  render() {
    const style = {
      get color(): string {
        throw new Error('unreadable color');
      },
    };
    return <View style={style} />;
  }
}

let serializationError: unknown;
try {
  renderWidgetOnce(<InvalidStyle />);
} catch (error) {
  serializationError = error;
}
check(
  'failed serialization preserves the error and unmounts the widget',
  serializationError instanceof Error && serializationError.message === 'unreadable color' && cleanupRan
);

// Determinism: same input -> identical serialized output
const a = renderWidgetOnce(<Counter count={1} />);
const b = renderWidgetOnce(<Counter count={1} />);
check('deterministic tags across renders', JSON.stringify(a) === JSON.stringify(b));

// Tags are unique within a render
const collected: number[] = [];
(function walk(nodes: SerializedNode[]) {
  for (const n of nodes) {
    collected.push(n.tag);
    if (n.kind === 'element') walk(n.children);
  }
})(tree);
check('tags unique within a render', new Set(collected).size === collected.length);

if (failures > 0) {
  // eslint-disable-next-line no-console
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
} else {
  // eslint-disable-next-line no-console
  console.log('\nAll checks passed ✅');
}
