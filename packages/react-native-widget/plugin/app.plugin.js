// Expo config-plugin entry for @appsent-co/react-native-widget.
//
// Expo resolves a package's plugin from `app.plugin.js` at the package root.
// The real implementation is the typed `plugin/src/withWidget.ts`, compiled to
// `plugin/build/withWidget.js` (tsc, see plugin/tsconfig.json).
const fs = require('fs');
const path = require('path');

const builtEntry = path.join(__dirname, 'build', 'withWidget.js');
if (!fs.existsSync(builtEntry)) {
  throw new Error(
    '[@appsent-co/react-native-widget] config plugin not built. ' +
      'Run `pnpm --filter @appsent-co/react-native-widget build:plugin` ' +
      '(or `tsc -p packages/react-native-widget/plugin/tsconfig.json`) before using the plugin.'
  );
}

const withWidget = require(builtEntry).default;

module.exports = withWidget;
module.exports.default = withWidget;
