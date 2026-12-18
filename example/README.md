# Expo 58 widget example

This project consumes the workspace package through its public exports. It
includes a counter, a bundled PNG and weather data loaded over HTTP. The
in-app gallery renders a preview. Use the system widget picker to exercise
the native host and persisted actions.

From the repository root, run

```sh
pnpm install --frozen-lockfile
pnpm build:pkg
cd example
pnpm exec expo install --check
pnpm build:widget --hbc
pnpm exec expo prebuild --clean
pnpm android
# or pnpm ios
```

Clean prebuild replaces generated iOS and Android projects. Save any manual
native changes first. The plugin writes the WidgetKit extension in
`targets/widget`. It preserves customized scaffold files and regenerates
`index.swift`. For signed iOS builds configure `ios.appleTeamId` and provision
the shared App Group for both targets.

The example targets iOS 17 and Android API 31 or newer. Use the Expo SDK 58
toolchain, Android SDK 37 and a native build. Android autolinks the package.
For fast iteration use `pnpm start` with a development build. Metro serves the
widget through `withWidget` and the app calls `enableWidgetHotReload()` in
development. Rebuild the embedded bundle and run prebuild again for releases.

See the [standalone setup guide](../packages/react-native-widget/README.md)
for installation outside the workspace.
