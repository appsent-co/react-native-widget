// The layout pass. Walks a serialized widget tree, builds the neutral Yoga IR
// (mapping RN styles + estimating text sizes), calls the engine primitive
// `globalThis.__RNW_YOGA_LAYOUT` (native Yoga via JSI on-device, `yoga-layout`
// in Node tests), and annotates each node with its computed `layout` frame.
//
// Mutates the nodes in place. If no engine is installed it no-ops (logs once)
// and the native adapter falls back to its style-based sizing.

import type { SerializedElement, SerializedNode } from '../reconciler/types';
import { DEFAULT_FONT_SIZE, measureText } from './measureText';
import { styleToYoga } from './style';
import { FlexDirection } from './yogaEnums';
import type { YogaLayoutInput, YogaNodeIR } from './types';

function styleOf(node: SerializedNode): Record<string, unknown> {
  if (node.kind === 'element') {
    const s = node.props.style;
    if (s && typeof s === 'object') return s as Record<string, unknown>;
  }
  return {};
}

/** A measured text-like leaf: a `Text` element, a bare text node, or a `Timer`
 *  (its rendered digits self-tick on-device, but for layout we measure a
 *  representative placeholder so it gets a frame like any other text leaf). Its
 *  inner content does not become separate Yoga nodes. */
function isTextLeaf(node: SerializedNode): boolean {
  return (
    node.kind === 'text' ||
    (node.kind === 'element' && (node.type === 'Text' || node.type === 'Timer'))
  );
}

/** A Timer's on-screen text is dynamic (the native view ticks it every second),
 *  so there is no static string to measure. Use a representative clock width so
 *  the Yoga leaf gets a sensible basis size (mirrors HH:MM:SS / M:SS digits). */
const TIMER_PLACEHOLDER = '00:00:00';

function textOf(node: SerializedNode): string {
  if (node.kind === 'text') return node.text;
  if (node.kind === 'element' && node.type === 'Timer') return TIMER_PLACEHOLDER;
  let out = '';
  for (const child of node.children) out += textOf(child);
  return out;
}

function fontSizeOf(node: SerializedNode): number {
  const fs = styleOf(node).fontSize;
  return typeof fs === 'number' && Number.isFinite(fs) ? fs : DEFAULT_FONT_SIZE;
}

/** A measured image leaf: an `Image` element. Like a text leaf it has no Yoga
 *  children — its basis size is the image's display size (intrinsic px / scale,
 *  per RN convention), which an explicit `style.width`/`style.height` overrides. */
function isImageLeaf(node: SerializedNode): boolean {
  return node.kind === 'element' && node.type === 'Image';
}

/** Display size (dp) of an `Image`'s `source`, per RN: `width/scale` x
 *  `height/scale`. Returns `undefined` for a dimension when the source is a bare
 *  string or lacks finite intrinsic dims — then the style width/height (or 0)
 *  decides. */
function imageDisplaySize(node: SerializedNode): {
  width: number | undefined;
  height: number | undefined;
} {
  const src =
    node.kind === 'element' ? (node.props.source as unknown) : undefined;
  if (!src || typeof src !== 'object') return { width: undefined, height: undefined };
  const s = src as { width?: unknown; height?: unknown; scale?: unknown };
  const scale =
    typeof s.scale === 'number' && Number.isFinite(s.scale) && s.scale > 0
      ? s.scale
      : 1;
  const dim = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) ? v / scale : undefined;
  return { width: dim(s.width), height: dim(s.height) };
}

let warnedNoEngine = false;

/**
 * Compute and attach Yoga frames to `nodes` (the serialized top-level widget
 * tree) for a widget cell of `cellWidth` x `cellHeight` dp.
 */
export function computeLayout(
  nodes: SerializedNode[],
  cellWidth: number,
  cellHeight: number
): void {
  const engine = globalThis.__RNW_YOGA_LAYOUT;
  if (typeof engine !== 'function') {
    if (!warnedNoEngine) {
      warnedNoEngine = true;
      // eslint-disable-next-line no-console
      console.warn(
        '[react-native-widget] no __RNW_YOGA_LAYOUT engine installed — ' +
          'skipping layout pass (native adapter uses style sizes).'
      );
    }
    return;
  }

  const irNodes: YogaNodeIR[] = [];
  const refs: (SerializedNode | null)[] = [];

  // Synthetic root sized to the widget cell; the real top-level nodes are its
  // flex children, so their frames come out relative to (0,0) of the cell.
  const ROOT = 0;
  irNodes.push({
    style: { flexDirection: FlexDirection.Column, width: cellWidth, height: cellHeight },
    children: [],
  });
  refs.push(null);

  // Push a node and its subtree; returns its IR index.
  const visit = (node: SerializedNode): number => {
    const index = irNodes.length;
    if (isTextLeaf(node)) {
      const { width, height } = measureText(textOf(node), fontSizeOf(node));
      // Carry the estimate as the leaf's basis size, but still let real flex
      // styles (from a <Text style>) apply on top.
      const style = styleToYoga(styleOf(node));
      if (style.width === undefined) style.width = width;
      if (style.height === undefined) style.height = height;
      irNodes.push({ style, children: [] });
      refs.push(node);
      return index;
    }
    if (isImageLeaf(node)) {
      // An Image is a measured LEAF (no Yoga children): its basis is the source's
      // display size (intrinsic px / scale), but an explicit <Image style> width/
      // height wins. A bare-string source has no intrinsic dims, so basis stays
      // undefined and the style (or 0) decides.
      const { width, height } = imageDisplaySize(node);
      const style = styleToYoga(styleOf(node));
      if (style.width === undefined && width !== undefined) style.width = width;
      if (style.height === undefined && height !== undefined) style.height = height;
      irNodes.push({ style, children: [] });
      refs.push(node);
      return index;
    }
    const ir: YogaNodeIR = { style: styleToYoga(styleOf(node)), children: [] };
    irNodes.push(ir);
    refs.push(node);
    ir.children = (node as SerializedElement).children.map(visit);
    return index;
  };

  irNodes[ROOT].children = nodes.map(visit);

  const input: YogaLayoutInput = {
    root: ROOT,
    width: cellWidth,
    height: cellHeight,
    nodes: irNodes,
  };

  const frames = engine(input);
  for (let i = 0; i < refs.length; i++) {
    const ref = refs[i];
    const frame = frames[i];
    if (ref && frame) ref.layout = frame;
  }
}
