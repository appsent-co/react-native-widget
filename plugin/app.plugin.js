// Expo config-plugin entry for @appsent-co/react-native-widget.
//
// Expo resolves a package's plugin from `app.plugin.js` at the package root.
// The real implementation is the typed `plugin/src/withWidget.ts`, compiled to
// `plugin/build/withWidget.js` (tsc, see plugin/tsconfig.json). We require the
// build output when present and fall back to a friendly error otherwise.
let withWidget;
try {
  // Compiled output (shipped in the published tarball).
  withWidget = require('./build/withWidget').default;
} catch (_e) {
  throw new Error(
    '[@appsent-co/react-native-widget] config plugin not built. ' +
      'Run `pnpm --filter @appsent-co/react-native-widget build:plugin` ' +
      '(or `tsc -p plugin/tsconfig.json`) before using the plugin.'
  );
}

module.exports = withWidget;
module.exports.default = withWidget;
