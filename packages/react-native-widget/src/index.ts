// Public API for the widget renderer core. The headless Hermes bootstrap
// (polyfills, console) and the `registerWidget` / `runtime.render` entry
// the native host calls live in `./headless`: a widget app imports component
// primitives from here and the registration entry from there.

export { View, type ViewProps } from './authoring/components/View';
export { Text, type TextProps } from './authoring/components/Text';
export { Button, type ButtonProps } from './authoring/components/Button';
export { Link, type LinkProps } from './authoring/components/Link';
export { Toggle, type ToggleProps } from './authoring/components/Toggle';
export { Timer, type TimerProps } from './authoring/components/Timer';
export {
  Image,
  type ImageProps,
  type ImageSource,
  type WidgetAccentedRenderingMode,
} from './authoring/components/Image';

export {
  defineAction,
  invokeAction,
  type ActionDescriptor,
  type ActionHandler,
} from './authoring/registry/actions';

export {
  defineLoader,
  type LoaderContext,
  type LoaderFn,
} from './authoring/registry/loader';

export { widgetAssetUri } from './storageKeys';
export { createWidgetStorage, getWidgetStorage, setWidgetStorage } from './authoring/registry/storage';
export {
  useColorScheme,
  useWidgetConfig,
  useWidgetContext,
  useWidgetFamily,
  type ColorScheme,
  type WidgetFamily,
  type WidgetRenderContext,
} from './authoring/registry/renderContext';

export { renderWidgetOnce } from './reconciler/render';
export { createWidgetComponent } from './reconciler/createWidgetComponent';
export { serializeNode, serializeTree } from './reconciler/serialize';
export {
  registerWidget,
  getWidgetPolicy,
  getWidgetLoaderName,
  DEFAULT_WIDGET,
  type WidgetComponent,
  type RefreshPolicy,
  type RegisterWidgetOptions,
} from './authoring/registry/registerWidget';
export type { ComputeLayoutOptions } from './layout';
export { renderRegisteredWidget } from './authoring/registry/renderRegisteredWidget';

export type {
  Style,
  CommonProps,
  Tag,
  Instance,
  ElementInstance,
  TextInstance,
  Container,
  SerializedNode,
  SerializedElement,
  SerializedText,
} from './reconciler/types';
