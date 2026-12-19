// Entry point for the host React Native app to push fresh state into a widget
// and trigger an OS re-render:
//
//   import { mergeWidgetState } from '@appsent-co/react-native-widget/app';
//   mergeWidgetState({ tempF: 71 });
//
// This entry must never be reachable from the widget entries ('.' or
// './headless'). It pulls in the `ReactWidgetCenter` TurboModule client (the
// ./widgetCenter wrapper over the ./NativeReactWidgetCenter codegen spec), which
// belongs to the full RN app process, never the headless widget extension. It
// therefore re-exports only the push API and none of the widget runtime (no
// polyfills, no ABI install, no authoring components).

export {
  setWidgetState,
  compareAndRemoveWidgetState,
  mergeWidgetState,
  getWidgetState,
  reloadWidget,
  publishWidgetPreviews,
  stageDevBundle,
  stageDevBundleBytecode,
  isWidgetCenterAvailable,
  type WidgetState,
} from './widgetCenter';

export {
  createWidgetStore,
  subscribeWidgetState,
  saveWidgetAsset,
  getWidgetAsset,
  removeWidgetAsset,
  type WidgetStore,
} from './widgetStore';
export {widgetAssetUri} from './storageKeys';
export {createWidgetStorageAdapter, type WidgetStorageAdapter} from './storageAdapter';

// DEV widget hot reload (Voltra-style __accept hook + dev-server poll). Lives in
// the app island; a no-op in release builds.
export {enableWidgetHotReload, type HotReloadOptions} from './hotReload';
