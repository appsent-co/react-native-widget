import type { YogaLayoutFn } from '../layout/types';
import type { NativeFetch } from './fetch';
import type { RenderResult } from '../authoring/registry/renderRegisteredWidget';

export interface WidgetHost {
  layout?: YogaLayoutFn;
  supportsTextMeasurement?: boolean;
  fetch?: NativeFetch;
}

export interface WidgetRuntime {
  registeredWidgetNames(): string[];
  render(props: string, options?: string, storage?: string, data?: string): RenderResult;
  load(widget: string, context?: string): Promise<string>;
  invokeAction(name: string, params?: string, storage?: string): string | Promise<string>;
  getPolicy(widget: string): string;
}

interface WidgetBridge {
  host: WidgetHost;
  runtime?: WidgetRuntime;
}

// The host creates this object before evaluating a headless bundle.
// Importing the library outside Hermes should leave the global namespace alone.
export const bridge = (globalThis as { __RNWidget?: WidgetBridge }).__RNWidget;
