// Bundle entry for the example widget. esbuild bundles this (+ React, the
// reconciler, and the renderer) into a single IIFE that the native Hermes host
// evaluates; importing `headless` installs the polyfills and exposes
// `globalThis.__RNW_WIDGET_RENDER`, then `registerWidget` makes our component
// the one that entry renders.
import { registerWidget } from '@appsent-co/react-native-widget/headless';

import { SampleWidget } from './SampleWidget';

registerWidget(SampleWidget);
