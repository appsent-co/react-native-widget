// Expo resolves a package's config plugin from `app.plugin.js` at the package
// root, so the example can reference us by name: `@appsent-co/react-native-widget`.
//
// Mid-rebuild quirk: the published JS lives here in packages/react-native-widget,
// but the typed config plugin (and the in-repo native podspec it bridges to) still
// lives at the repo root under plugin/. So this is a thin re-export of the root
// plugin entry; once the plugin moves into this package this bridge goes away.
module.exports = require('../../plugin/app.plugin.js');
