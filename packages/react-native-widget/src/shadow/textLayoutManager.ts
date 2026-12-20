import type { Style } from '../reconciler/types';
import { finiteNumber } from '../layout/style';
import { DEFAULT_FONT_SIZE, measureText } from '../layout/measureText';
import type { TextMeasureIR } from '../layout/types';
import type { ShadowNode, LayoutContext } from './types';
import { attributedString } from './attributedString';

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

export function measureTextLeaf(shadow: ShadowNode, context: LayoutContext): void {
  const { node, layout, style } = shadow;
  const { text, runs } = attributedString(node);
  const fontSize = finiteNumber(style.fontSize) ?? DEFAULT_FONT_SIZE;
  if (context.nativeTextMeasure) {
    const limit = node.kind === 'element' ? node.props.numberOfLines : undefined;
    layout.textMeasure = nativeTextMetrics(text, fontSize, context.fontScale, style, limit);
    if (runs) layout.textMeasure.textRunsJSON = JSON.stringify(runs);
  } else {
    const size = measureText(text, fontSize * context.fontScale);
    layout.style.width ??= size.width;
    layout.style.height ??= size.height;
  }
}
