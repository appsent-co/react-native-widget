// Bundle entry point for the headless widget runtime. A widget app's JS
// entry imports from here:
//
//   import { registerWidget } from '@appsent-co/react-native-widget/headless';
//   import { MyWidget } from './MyWidget';
//   registerWidget(MyWidget);
//
// Importing this module (a) installs the runtime polyfills as a side effect and
// (b) exposes `globalThis.__RNW_WIDGET_RENDER`, the single entry the native
// Hermes host calls after evaluating the bundle:
//
//   globalThis.__RNW_WIDGET_RENDER(propsJson, widgetName?) -> SerializedNode[] JSON
//
// Keeping the contract a plain `string -> string` means the JS never references
// any host API — the same bundle runs under Android Hermes today and the
// deferred iOS host later.

import './runtime/polyfills';
import { invokeAction } from './actions';
import { renderRegisteredWidget } from './registerWidget';

declare global {
  // eslint-disable-next-line no-var
  var __RNW_WIDGET_RENDER:
    | ((propsJson: string, optsJson?: string, storageJson?: string) => string)
    | undefined;
  // eslint-disable-next-line no-var
  var __RNW_ACTIONS:
    | { invoke: (name: string, paramsJson?: string, storageJson?: string) => string }
    | undefined;
}

// optsJson carries the widget cell size (for the Yoga layout pass) + widget name:
//   { "width": <dp>, "height": <dp>, "widget": "<name>" }
(globalThis as { __RNW_WIDGET_RENDER?: unknown }).__RNW_WIDGET_RENDER = (
  propsJson: string,
  optsJson?: string,
  storageJson?: string
): string => renderRegisteredWidget(propsJson ?? '{}', optsJson, storageJson);

// Action invocation entry the native broadcast path calls after a tap. The
// storage snapshot flows in; any mutation comes back in the result's `state`.
(globalThis as { __RNW_ACTIONS?: unknown }).__RNW_ACTIONS = {
  invoke: (name: string, paramsJson?: string, storageJson?: string): string =>
    invokeAction(name, paramsJson, storageJson),
};

export { registerWidget, DEFAULT_WIDGET } from './registerWidget';
export type { WidgetComponent } from './registerWidget';
export { defineAction } from './actions';
export type { ActionDescriptor, ActionHandler } from './actions';
export { getWidgetStorage, setWidgetStorage } from './storage';
