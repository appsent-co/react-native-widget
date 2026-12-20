import type { SerializedNode } from '../reconciler/types';
import { asRecord } from '../runtime/jsonSafe';
import { finiteNumber, styleToYoga } from '../layout/style';
import type { YogaStyleIR } from '../layout/types';
import { prepareText } from './attributedString';
import { measureTextLeaf } from './textLayoutManager';
import type { ComponentDescriptor, LayoutContext, ShadowNode } from './types';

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

const container: ComponentDescriptor = {};
const text: ComponentDescriptor = { prepare: prepareText, measure: measureTextLeaf };
const timer: ComponentDescriptor = { measure: measureTextLeaf };
const image: ComponentDescriptor = {
  prepare({ props }) {
    if (typeof props.source === 'string') props.source = { uri: props.source };
  },
  measure({ node, layout }) {
    if (node.kind === 'element') applyImageSize(layout.style, node.props.source);
  },
};

export function descriptorFor(node: SerializedNode): ComponentDescriptor {
  if (node.kind === 'text') return text;
  switch (node.type) {
    case 'Text': return text;
    case 'Timer': return timer;
    case 'Image': return image;
    default: return container;
  }
}

export function createShadowNode(node: SerializedNode, context: LayoutContext): ShadowNode {
  const descriptor = descriptorFor(node);
  const style = node.kind === 'element' ? asRecord(node.props.style) ?? {} : {};
  const shadow: ShadowNode = {
    node,
    style,
    layout: { style: styleToYoga(style), children: [] },
    children: !descriptor.measure && node.kind === 'element' ? node.children : [],
  };
  descriptor.measure?.(shadow, context);
  return shadow;
}
