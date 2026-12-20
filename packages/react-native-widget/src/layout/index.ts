// The layout pass. Walks a serialized widget tree, builds the neutral Yoga IR
// (mapping RN styles + estimating text sizes), calls the supplied layout
// engine (native Yoga via JSI on-device, `yoga-layout`
// in Node tests), and annotates each node with its computed `layout` frame.
//
// Mutates the nodes in place. If no engine is installed it no-ops (logs once)
// and the native adapter falls back to its style-based sizing.

import type { SerializedNode } from '../reconciler/types';
import { createShadowNode } from '../shadow/descriptors';
import { FlexDirection } from './yogaEnums';
import type { YogaLayoutFn, YogaLayoutInput, YogaNodeIR } from './types';

let warnedNoEngine = false;

export interface ComputeLayoutOptions {
  engine?: YogaLayoutFn;
  supportsTextMeasurement?: boolean;
}

/**
 * Compute and attach Yoga frames to `nodes` (the serialized top-level widget
 * tree) for a widget cell of `cellWidth` x `cellHeight` dp.
 */
export function computeLayout(
  nodes: SerializedNode[],
  cellWidth: number,
  cellHeight: number,
  options?: ComputeLayoutOptions,
  fontScale = 1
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

  const context = { nativeTextMeasure: options?.supportsTextMeasurement === true, fontScale };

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
    const shadow = createShadowNode(node, context);
    const index = irNodes.length;
    irNodes.push(shadow.layout);
    refs.push(node);
    shadow.layout.children = shadow.children.map(visit);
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
