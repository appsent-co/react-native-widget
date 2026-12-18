# @appsent-co/react-native-widget

Build home screen widgets in React for **iOS 17+** (WidgetKit) and **Android 12+**
(API 31, RemoteViews). A native host starts Hermes, optionally loads data, then
renders a React tree and asks Yoga to calculate its layout. The OS displays the
result after JavaScript exits. A tap can run a named action in a fresh runtime,
save state and request a new snapshot.

## Run the Expo example

From the workspace root, install the dependencies and build the package and
config plugin. Use Xcode for iOS or the Android SDK for Android.

```sh
pnpm install
pnpm build:pkg
cd example
pnpm build:widget
pnpm exec expo prebuild
pnpm android  # or pnpm ios
```

Add a widget from the system widget picker. The [example entry](example/widget/index.tsx)
registers a [counter](example/widget/SampleWidget.tsx), an
[imported image](example/widget/LogoWidget.tsx) and a
[weather widget](example/widget/WeatherWidget.tsx) with a loader.

## Write a widget

In `widget/index.tsx`, import `registerWidget` from `/headless` to initialize the
runtime. Keep `react-native` and `@appsent-co/react-native-widget/app` in the
main app. The widget bundle runs independently.

```tsx
import { registerWidget } from '@appsent-co/react-native-widget/headless';
import {
  Button, Text, View, defineAction, getWidgetStorage, setWidgetStorage,
} from '@appsent-co/react-native-widget';

const increment = defineAction('increment', () => {
  setWidgetStorage('count', getWidgetStorage<number>('count', 0) + 1);
});

function Counter() {
  return (
    <View style={{ padding: 12, gap: 8 }}>
      <Text>{String(getWidgetStorage('count', 0))}</Text>
      <Button action={increment()}><Text>+1</Text></Button>
    </View>
  );
}

registerWidget(Counter, 'counter');
```

`increment()` creates a serializable action descriptor. The handler runs on tap.
For data that can change independently of taps, use `defineLoader` and pass its
name to `registerWidget` along with a `refresh` policy. Loaders and async actions
can `await fetch(...)`. Components render synchronously from props, loaded
`data` and widget storage.

## Configure Expo

The package targets React 19+ and React Native 0.81+. For an Expo project, use
Expo and `@expo/config-plugins` 54+ and a native build. Add the widget to
`expo.plugins` in `app.json`, using the same unique name as `registerWidget`.

```json
[
  "@appsent-co/react-native-widget",
  { "widgets": [{ "name": "counter", "displayName": "Counter" }] }
]
```

For widgets with a loader, set `dataDriven: true` on the matching entry.
See the [example config](example/app.json) for platform minimums, iOS App
Group entitlements and Android previews. The plugin defaults to the App Group
`group.<ios.bundleIdentifier>`.

Build `widget/dist/widget.bundle.js` before prebuild. The
[example build script](example/scripts/build-widget.mjs) uses esbuild with
`bundleOptions` and `patchHermesInterop` from the [widget bundler](packages/react-native-widget/bundler.mjs),
available to apps as `@appsent-co/react-native-widget/bundler`. Prebuild copies
the output into the native targets. If shipping `widget.hbc`, use a matching
Hermes compiler and regenerate bytecode whenever the source changes. The host
prefers bytecode when both are present.

**Upgrading the bridge** requires rebuilding the embedded bundle and native
targets together. Debug builds now read staged bundles from `rnw-dev-v2` and
ignore earlier staged artifacts.

## Update widgets from the app

Import the app API from `@appsent-co/react-native-widget/app`. Use
`setWidgetState` to replace state, `mergeWidgetState` to apply a shallow patch,
or `getWidgetState` to read it.
Writes request a refresh. Use `reloadWidget` to refresh without a write.
`publishWidgetPreviews` updates the Android widget picker on API 35+.

For development, wrap Metro with [`withWidget`](example/metro.config.js) and
call `enableWidgetHotReload()` in the app. Release builds use embedded code.

## Verify changes

Run `pnpm typecheck` and `pnpm test` from the workspace root. The
[protocol](protocol/PROTOCOL.md) describes the JS and native boundary,
serialized nodes, layout, storage and refresh scheduling.
