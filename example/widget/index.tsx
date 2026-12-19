// Bundle entry for the example widget; the native Hermes host evaluates the
// bundled IIFE. Importing `headless` installs the polyfills and exposes
// `__RNWidget.runtime.render`; `registerWidget` selects which component
// that entry renders.
import { registerWidget } from '@appsent-co/react-native-widget/headless';

import { FocusWidget } from './FocusWidget';
import { SampleWidget } from './SampleWidget';
import { WeatherWidget, loadWeather } from './WeatherWidget';
import { LogoWidget } from './LogoWidget';

// Every widget has an explicit, unique name — it's the join key to the plugin's
// `widgets` config and the native render lookup.
registerWidget(SampleWidget, 'sample');
registerWidget(FocusWidget, 'focus');

// Demonstrates the standard JS image import: `import logo from './logo.png'`
// inlines the PNG as a data URI at bundle time (selected by name "logo").
registerWidget(LogoWidget, 'logo');

// A data-driven widget selected by name ("weather"): a loader fetches live
// weather in a headless pre-pass, and it declares a periodic refresh cadence.
registerWidget(WeatherWidget, 'weather', {
  loader: loadWeather,
  refresh: { kind: 'periodic', everyMs: 30 * 60_000 },
});
