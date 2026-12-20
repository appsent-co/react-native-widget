import type { SerializedElement, SerializedNode, Style } from '../reconciler/types';
import type { YogaNodeIR } from '../layout/types';

export interface LayoutContext {
  readonly fontScale: number;
  readonly nativeTextMeasure: boolean;
}

/** Transient layout projection. Inline descendants stay in the render snapshot
 *  but only container children receive independent Yoga frames. */
export interface ShadowNode {
  readonly node: SerializedNode;
  readonly style: Style;
  readonly layout: YogaNodeIR;
  readonly children: readonly SerializedNode[];
}

export interface ComponentDescriptor {
  prepare?(element: SerializedElement): void;
  measure?(shadow: ShadowNode, context: LayoutContext): void;
}
