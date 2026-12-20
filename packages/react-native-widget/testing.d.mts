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

type Snapshot = string | Record<string, unknown>;
export function storageJSON(namespace: string, values: Record<string, unknown>, instanceId?: string): string;
type BundleOptions = Pick<LayoutOptions, 'textMeasurer'>;
interface Bundle {
  names(): string[];
  render(widget: string, options?: {
    props?: Record<string, unknown>; data?: unknown; storage?: Snapshot;
    width?: number; height?: number; family?: string; colorScheme?: 'light' | 'dark';
    platform?: 'ios' | 'android'; osVersion?: string; fontScale?: number; config?: Record<string, unknown>;
  }): SerializedNode[];
  invokeAction(name: string, params?: Record<string, unknown>, storage?: Snapshot):
    Promise<{ ok: true; result: unknown; state?: Record<string, unknown> }>;
  getPolicy(widget: string): unknown;
}
export function loadWidgetBundle(path: string, options?: BundleOptions): Bundle;
export function widgetBundleFromSource(source: string, options?: BundleOptions & { filename?: string }): Bundle;
