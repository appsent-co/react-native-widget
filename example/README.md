# Expo 58 widget example

This project consumes the workspace package through its public exports. It
includes Daily Focus, a counter, a bundled PNG and weather data loaded over HTTP. The
in-app gallery renders a preview. Use the system widget picker to exercise
the native host and persisted actions.

## Daily Focus

Open the gallery and try Small, Medium and Large. Auto follows system
appearance. Light and Dark override the preview only.

1. Add **Daily Focus** from the system widget picker. Its registration is
   `focus`, while the WidgetKit kind is `Daily Focus`. The extension inherits
   the example app's version 1.2.0 and build 12.
2. Tap **Done**. The highlighted task and progress bar advance. The button
   becomes **Start again** after the fourth task. Tap outside the button to
   open `widgetexample://focus` and check that both views show the same step.
3. Resize the widget. Medium adds a progress count and large adds a checklist.
   Android starts at 2×2 and requests resize limits for 4×4. The launcher
   determines the available sizes from its grid and free space.
4. Change system appearance with the app closed. The card follows the system.
   The label uses Nunito Regular and the task uses an inline ExtraBold span.
   Both faces and the font license are in `widget/fonts`.
5. Use VoiceOver or TalkBack to inspect the progress, checklist image and
   task-specific button label. The preview uses the same action descriptor.

## Counter

In a native build, add **RN Widget** and tap **+1** on the home screen.
Reopen the gallery to see the same count. **Reset count** writes a patch back
to the shared store. The app uses `subscribeWidgetState` to follow changes
and falls back to local preview state when the module is unavailable.

## Run the example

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

The app targets iOS 16.4 and Android API 24. Widgets require iOS 17 or Android API 31. Use the Expo SDK 58
toolchain, Android SDK 37 and a native build. Android autolinks the package.
For fast iteration use `pnpm start` with a development build. Metro serves the
widget through `withWidget` and the app calls `enableWidgetHotReload()` in
development. Rebuild the embedded bundle and run prebuild again for releases.

See the [standalone setup guide](../packages/react-native-widget/README.md)
for installation outside the workspace.
