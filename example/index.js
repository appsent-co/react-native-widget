import { registerRootComponent } from 'expo';
import { enableWidgetHotReload } from '@appsent-co/react-native-widget/app';

import App from './App';

// DEV widget hot reload. Metro itself (via metro.config.js →
// scripts/metroWidgetDevServer.mjs) watches widget/* and serves the freshest
// bundle on its own port — so a single `expo start` is all that runs. This hooks
// Metro Fast Refresh + polls the dev server, then stages the new bundle and
// re-renders the on-device widgets. A no-op in release builds (and in Expo Go,
// where the native module isn't linked).
//
// Pass { bytecode: true } to stage Hermes BYTECODE instead of JS source — use it
// to measure the widget host's real memory footprint (bytecode skips the source
// parse/compile transient that inflates the heap).
if (__DEV__) {
  enableWidgetHotReload({bytecode: true});
}

// registerRootComponent calls AppRegistry.registerComponent('main', () => App)
// and sets up the Expo environment for both Expo Go and a native build.
registerRootComponent(App);
