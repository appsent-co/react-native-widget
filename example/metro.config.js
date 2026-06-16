// Metro config for the Expo example living inside the pnpm monorepo. Metro needs
// to (1) watch the workspace root so edits to the published package source are
// picked up, and (2) resolve modules from the example's node_modules + the
// workspace root.
//
// IMPORTANT (pnpm): do NOT set `resolver.disableHierarchicalLookup = true`. That
// flag is for yarn/npm hoisted layouts; pnpm puts transitive deps (e.g.
// expo-modules-core) in a symlinked `.pnpm` store that Metro can only reach by
// walking up the tree, so disabling hierarchical lookup breaks resolution. We
// rely on Metro's symlink support (on by default) instead.
//
// WIDGET HOT RELOAD is one line: `withWidget` mounts the widget dev server on
// Metro's own port (serves /__rnw/bundle.js + /bundle.hbc + /version), so a single
// `expo start` watches + serves the widget bundle. See the package's `./metro`
// export. The app-island `enableWidgetHotReload()` polls + fetches from there.
const { getDefaultConfig } = require('expo/metro-config');
const { withWidget } = require('@appsent-co/react-native-widget/metro');
const path = require('path');

const projectRoot = __dirname;
// The repo root is one level up: <repo>/example → <repo>.
const workspaceRoot = path.resolve(projectRoot, '..');

const config = getDefaultConfig(projectRoot);

config.watchFolders = [workspaceRoot];

config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(workspaceRoot, 'node_modules'),
];

module.exports = withWidget(config);
