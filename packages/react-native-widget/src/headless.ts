// Bundle entry point for the headless widget runtime. A widget app's JS entry
// imports from here:
//
//   import { registerWidget } from '@appsent-co/react-native-widget/headless';
//   import { MyWidget } from './MyWidget';
//   registerWidget(MyWidget);
//
// Importing this module (a) installs the runtime polyfills as a side effect and
// (b) installs the `__RNWidget.runtime` entries the native Hermes host calls
// after evaluating the bundle.

import './runtime/polyfills';
import { installAbi } from './runtime/abi';

installAbi();

export { registerWidget, DEFAULT_WIDGET } from './authoring/registry/registerWidget';
export type {
  WidgetComponent,
  RefreshPolicy,
  RegisterWidgetOptions,
} from './authoring/registry/registerWidget';
export { defineAction } from './authoring/registry/actions';
export type { ActionDescriptor, ActionHandler } from './authoring/registry/actions';
export { defineLoader } from './authoring/registry/loader';
export type { LoaderContext, LoaderFn } from './authoring/registry/loader';
export { widgetAssetUri } from './storageKeys';
export { createWidgetStorage, getWidgetStorage, setWidgetStorage } from './authoring/registry/storage';
export {
  useColorScheme,
  useWidgetConfig,
  useWidgetContext,
  useWidgetFamily,
} from './authoring/registry/renderContext';
export type {
  ColorScheme,
  WidgetFamily,
  WidgetRenderContext,
} from './authoring/registry/renderContext';
