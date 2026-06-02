// Public API for the widget renderer core. The headless Hermes bootstrap
// (polyfills, console) + the `registerWidget` / `__RNW_WIDGET_RENDER` entry the
// native host calls live in `./headless` (Phase 1b) — a widget app imports
// component primitives from here and the registration entry from there.

export { View, type ViewProps } from './components/View';
export { Text, type TextProps } from './components/Text';
export { Button, type ButtonProps } from './components/Button';
export { Link, type LinkProps } from './components/Link';
export { Toggle, type ToggleProps } from './components/Toggle';

export {
  defineAction,
  invokeAction,
  type ActionDescriptor,
  type ActionHandler,
} from './actions';

export { getWidgetStorage, setWidgetStorage } from './storage';

export { renderWidgetOnce } from './render';
export { createWidgetComponent } from './createWidgetComponent';
export { serializeNode, serializeTree } from './serialize';
export {
  registerWidget,
  renderRegisteredWidget,
  DEFAULT_WIDGET,
  type WidgetComponent,
} from './registerWidget';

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
} from './types';
