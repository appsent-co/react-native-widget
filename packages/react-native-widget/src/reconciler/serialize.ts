// Turn the mutable JS host tree into a plain-JSON snapshot the native widget
// host can consume. The snapshot is intentionally free of functions and React
// internals: a widget is rendered headlessly with no live runtime at display
// time, so anything handed to native must be self-contained data.
//
// Function-valued props are dropped here. Interaction does not flow through live
// callbacks (there's no runtime to call back into when the widget is on screen)
// — it flows through serializable `action` descriptors. A stray
// `onPress={() => ...}` is a no-op by design, and we warn rather than silently
// embed something unrenderable.

import { resolveStyle } from './resolveStyle';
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
    // Resolve color-valued style keys to one canonical rgba form here so the
    // serialized tree that crosses to native carries pre-resolved colors and the
    // native side needs no color parser.
    if (key === 'style' && value && typeof value === 'object') {
      out[key] = resolveStyle(value as Record<string, unknown>);
      continue;
    }
    // Normalize bare-string Image `source` (e.g. `<Image source="file://..." />`)
    // to the canonical `{ uri }` wire shape both native renderers expect.
    if (type === 'Image' && key === 'source' && typeof value === 'string') {
      out[key] = { uri: value };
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
  if (el.type === 'Text') {
    delete el.props.textRuns;
    const style = el.props.style as Record<string, unknown> | undefined;
    if (style?.fontFamily || el.children.some(child => child.kind === 'element')) {
      const runs: Record<string, unknown>[] = [];
      function visit(child: SerializedNode, inherited: Record<string, unknown>) {
        if (child.kind === 'text') {
          if (!child.text) return;
          const { color, fontSize, fontWeight, fontFamily, textDecorationLine } = inherited;
          runs.push({
            text: child.text,
            style: {
              color,
              fontSize: typeof fontSize === 'number' && Number.isFinite(fontSize) && fontSize > 0
                ? fontSize : undefined,
              fontWeight: typeof fontWeight === 'string' || typeof fontWeight === 'number'
                ? fontWeight : undefined,
              textDecorationLine: typeof textDecorationLine === 'string' ? textDecorationLine : undefined,
              fontFamily: typeof fontFamily === 'string' ? fontFamily : undefined,
            },
          });
          return;
        }
        const next = { ...inherited, ...(child.props.style as object) };
        child.children.forEach(item => visit(item, next));
      }
      visit(el, {});
      el.props.textRuns = runs;
    }
  }
  return el;
}

export function serializeTree(container: Container): SerializedNode[] {
  return container.children.map(serializeNode);
}
