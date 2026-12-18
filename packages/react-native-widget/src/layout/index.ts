// The layout pass. Walks a serialized widget tree, builds the neutral Yoga IR
// (mapping RN styles + estimating text sizes), calls the supplied layout
// engine (native Yoga via JSI on-device, `yoga-layout`
// in Node tests), and annotates each node with its computed `layout` frame.
//
// Mutates the nodes in place. If no engine is installed it no-ops (logs once)
// and the native adapter falls back to its style-based sizing.

import type { SerializedNode, Style } from '../reconciler/types';
import { asRecord } from '../runtime/jsonSafe';
import { DEFAULT_FONT_SIZE, measureText } from './measureText';
import { finiteNumber, styleToYoga } from './style';
import { FlexDirection } from './yogaEnums';
import type { TextMeasureIR, YogaLayoutFn, YogaLayoutInput, YogaNodeIR, YogaStyleIR } from './types';

// A timer has no static text. Reserve space for its ticking clock.
const TIMER_PLACEHOLDER = '00:00:00';

function textOf(node: SerializedNode): string {
  if (node.kind === 'text') return node.text;
  if (node.type === 'Timer') return TIMER_PLACEHOLDER;
  let text = '';
  for (const child of node.children) text += textOf(child);
  return text;
}

function nativeTextMetrics(
  text: string,
  fontSize: number,
  fontScale: number,
  style: Style,
  lineLimit: unknown
): TextMeasureIR {
  const metrics: TextMeasureIR = { text, fontSize };
  const { fontWeight } = style;
  if (typeof fontWeight === 'string' && fontWeight.length > 0) {
    metrics.fontWeight = fontWeight;
  } else if (finiteNumber(fontWeight) !== undefined) {
    metrics.fontWeight = String(fontWeight);
  }
  const lineHeight = finiteNumber(style.lineHeight);
  const numberOfLines = finiteNumber(lineLimit);
  if (lineHeight !== undefined && lineHeight > 0) metrics.lineHeight = lineHeight;
  if (numberOfLines !== undefined && numberOfLines > 0) {
    metrics.numberOfLines = Math.floor(numberOfLines);
  }
  if (fontScale !== 1) metrics.fontScale = fontScale;
  return metrics;
}

// Explicit style dimensions override the image's intrinsic size in dp.
function applyImageSize(style: YogaStyleIR, source: unknown): void {
  const image = asRecord(source);
  if (!image) return;
  const density = finiteNumber(image.scale);
  const scale = density !== undefined && density > 0 ? density : 1;
  const width = finiteNumber(image.width);
  const height = finiteNumber(image.height);
  if (width !== undefined) style.width ??= width / scale;
  if (height !== undefined) style.height ??= height / scale;
}

let warnedNoEngine = false;

export interface ComputeLayoutOptions {
  engine?: YogaLayoutFn;
  supportsTextMeasurement?: boolean;
  /** System text scale factor (Dynamic Type on iOS / configuration.fontScale on
   *  Android). Defaults to 1. */
  fontScale?: number;
}

/**
 * Compute and attach Yoga frames to `nodes` (the serialized top-level widget
 * tree) for a widget cell of `cellWidth` x `cellHeight` dp.
 */
export function computeLayout(
  nodes: SerializedNode[],
  cellWidth: number,
  cellHeight: number,
  options?: ComputeLayoutOptions
): void {
  const engine = options?.engine;
  if (typeof engine !== 'function') {
    if (!warnedNoEngine) {
      warnedNoEngine = true;
      // eslint-disable-next-line no-console
      console.warn(
        '[react-native-widget] no layout engine supplied — ' +
          'skipping layout pass (native adapter uses style sizes).'
      );
    }
    return;
  }

  const nativeTextMeasure = options?.supportsTextMeasurement === true;
  const scale = finiteNumber(options?.fontScale);
  const fontScale = scale !== undefined && scale > 0 ? scale : 1;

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

  // Reserve each frame's index before visiting children. Text and image
  // leaves measure their own content and have no children in the Yoga tree.
  const visit = (node: SerializedNode): number => {
    const props = node.kind === 'element' ? node.props : {};
    const style = asRecord(props.style) ?? {};
    const layout: YogaNodeIR = { style: styleToYoga(style), children: [] };
    const index = irNodes.length;
    irNodes.push(layout);
    refs.push(node);

    if (node.kind === 'text' || node.type === 'Text' || node.type === 'Timer') {
      const text = textOf(node);
      const fontSize = finiteNumber(style.fontSize) ?? DEFAULT_FONT_SIZE;
      if (nativeTextMeasure) {
        // Leave automatic dimensions open for the native measure callback.
        layout.textMeasure = nativeTextMetrics(text, fontSize, fontScale, style, props.numberOfLines);
      } else {
        const size = measureText(text, fontSize * fontScale);
        layout.style.width ??= size.width;
        layout.style.height ??= size.height;
      }
    } else if (node.type === 'Image') {
      applyImageSize(layout.style, props.source);
    } else {
      layout.children = node.children.map(visit);
    }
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
