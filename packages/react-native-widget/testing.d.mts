import type { TextMeasureIR, YogaLayoutFn } from './dist/layout/types.js';
import type { SerializedNode } from './dist/reconciler/types.js';

interface LayoutOptions {
  fontScale?: number;
  textMeasurer?: (metrics: TextMeasureIR, width: number, widthMode: number,
    height: number, heightMode: number) => { width: number; height: number };
}
export function createYogaLayoutFn(options?: LayoutOptions): YogaLayoutFn;
export function layoutTree(nodes: SerializedNode[], width: number, height: number,
  options?: LayoutOptions): SerializedNode[];
type Allocation = { tag: number; requested: number; bytes: number };
export function androidBitmapBudget(nodes: SerializedNode[], options?: {
  screenPixels?: number; density?: number; sizes?: number; appearances?: 1 | 2;
}): {
  bytes: number; sharedBytes: number; textBytes: number; imageBytes: number;
  texts: (Allocation & { shared: boolean })[]; images: Allocation[];
};
