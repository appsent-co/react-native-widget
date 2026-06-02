// Turn the mutable JS host tree into a plain-JSON snapshot the native widget
// host can consume. The snapshot is intentionally free of functions and React
// internals: a widget is rendered headlessly with no live runtime at display
// time, so anything handed to native must be self-contained data.
//
// Function-valued props are dropped here. Interaction does NOT flow through
// live callbacks (there's no runtime to call back into when the widget is on
// screen) — it flows through serializable `action` descriptors produced by the
// upcoming defineAction() system. So a stray `onPress={() => ...}` is a no-op
// by design, and we warn rather than silently embed something unrenderable.

import type {
  Container,
  Instance,
  SerializedElement,
  SerializedNode,
} from './types';

function serializeProps(
  type: string,
  props: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key in props) {
    const value = props[key];
    if (typeof value === 'function') {
      // eslint-disable-next-line no-console
      console.warn(
        `[react-native-widget] <${type}> prop "${key}" is a function and was ` +
          `dropped — widgets have no live runtime at display time. Use an ` +
          `action descriptor (defineAction) instead of a callback.`
      );
      continue;
    }
    out[key] = value;
  }
  return out;
}

export function serializeNode(node: Instance): SerializedNode {
  if (node.kind === 'text') {
    return { tag: node.tag, kind: 'text', text: node.text };
  }
  const el: SerializedElement = {
    tag: node.tag,
    kind: 'element',
    type: node.type,
    props: serializeProps(node.type, node.props),
    children: node.children.map(serializeNode),
  };
  return el;
}

export function serializeTree(container: Container): SerializedNode[] {
  return container.children.map(serializeNode);
}
