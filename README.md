![@appsent-co/react-native-widget](./docs/static/header.png)

📚 **[Read the docs →](https://appsent-co.github.io/react-native-widget/)** · [API reference](https://appsent-co.github.io/react-native-widget/api) · [Example app](./example/README.md)

Build home screen widgets for **iOS and Android** with React. Write one
component, lay it out with Yoga, and render it with WidgetKit on iOS and
RemoteViews on Android. A button can update the widget while the app is closed.

> **Experimental release · 0.2.0**
> The example uses Expo SDK 58, React Native 0.88.2 and React 19.3.0. The API
> may change. Use a native build with Hermes. Expo Go cannot load the widget
> extension or Android provider.

## How it works

The system asks for a snapshot. A short-lived Hermes runtime loads the widget
bundle, optionally fetches data, and renders the component. The system keeps
the native result on screen after JavaScript exits.

| To do this | Use |
| --- | --- |
| Show a balance after the app syncs | [`mergeWidgetState` from the app](https://appsent-co.github.io/react-native-widget/data/app) |
| Count taps without opening the app | [`Button` and a named action](https://appsent-co.github.io/react-native-widget/data/actions) |
| Fetch a forecast in the background | [`defineLoader` and a refresh policy](https://appsent-co.github.io/react-native-widget/data/loaders) |
| Count down to a deadline | [`Timer` with an absolute timestamp](https://appsent-co.github.io/react-native-widget/renderer/controls) |
| Show two cities on the same home screen | [Per-instance configuration](https://appsent-co.github.io/react-native-widget/data/configuration) |

## Quick start with Expo

Start with an existing Expo SDK 58 app. The app can target iOS 16.4 and
Android 7 (API 24). Widgets require iOS 17+ or Android 12+ (API 31).
Use Xcode and CocoaPods for iOS or the Android SDK for Android.
The steps below add a working
counter to the system widget picker.

### 1. Install and configure

```sh
npm install @appsent-co/react-native-widget
npx expo install expo-build-properties
npm install --save-dev esbuild@0.24.2
npx expo install --check
```

Merge these settings into `app.json`. Use your own app identifiers, keep any
higher deployment targets, and add each plugin only once.

```json
{
  "expo": {
    "ios": { "bundleIdentifier": "com.example.counter" },
    "android": { "package": "com.example.counter" },
    "plugins": [
      ["@appsent-co/react-native-widget", {
        "widgets": [{ "name": "counter", "displayName": "Counter" }]
      }],
      ["expo-build-properties", {
        "ios": { "deploymentTarget": "16.4" },
        "android": { "minSdkVersion": 24 }
      }]
    ]
  }
}
```

For signed iOS device builds, set `expo.ios.appleTeamId` and provision the
same App Group for the app and extension. The plugin defaults to
`group.<ios.bundleIdentifier>`. Android uses React Native autolinking.

### 2. Create the widget

Save this as `widget/index.tsx`. Import the registration function from
`/headless` to initialize the widget runtime. Use the package's own components
inside the widget and keep `react-native` imports in the app.

```tsx
import { registerWidget } from '@appsent-co/react-native-widget/headless';
import {
  Button, Text, View, defineAction, getWidgetStorage, setWidgetStorage,
} from '@appsent-co/react-native-widget';

const increment = defineAction('increment', () => {
  const count = getWidgetStorage<number>('count', 0);
  setWidgetStorage('count', count + 1);
});

function Counter() {
  const count = getWidgetStorage<number>('count', 0);
  return (
    <View style={{ flex: 1, padding: 16, gap: 12, backgroundColor: '#0F172A' }}>
      <Text style={{ fontSize: 24, color: '#FFFFFF' }}>Count: {count}</Text>
      <Button action={increment()} style={{ padding: 10, backgroundColor: '#1D4ED8' }}>
        <Text style={{ color: '#FFFFFF' }}>+1</Text>
      </Button>
    </View>
  );
}

registerWidget(Counter, 'counter');
```

The string `counter` matches the name in `app.json`. Calling `increment()`
creates a description of the action. On a tap, a fresh Hermes runtime runs the
handler, saves the count, and requests another snapshot. Register actions at
module scope so the new runtime can find them.

### 3. Build the widget bundle

Save this as `build-widget.mjs` at the app root. The widget has its own entry
point and build step, separate from Metro's app bundle.

```js
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';
import {
  bundleOptions, patchHermesInterop, compileWidgetHbc,
} from '@appsent-co/react-native-widget/bundler';

const js = 'widget/dist/widget.bundle.js';
const hbc = 'widget/dist/widget.hbc';
const result = await build(bundleOptions({
  entry: 'widget/index.tsx', outfile: js, write: false,
}));
mkdirSync('widget/dist', { recursive: true });
rmSync(hbc, { force: true });
writeFileSync(js, patchHermesInterop(result.outputFiles[0].text));
if (process.argv.includes('--hbc')) compileWidgetHbc(js, hbc);
```

### 4. Run the app and add Counter

Run the bundle and prebuild commands, then launch the platform you want.

```sh
node build-widget.mjs --hbc
npx expo prebuild
npx expo run:ios
# Or on Android
npx expo run:android
```

Open the app once. On the home screen, open the widget picker, find your app,
and add **Counter**. Close the app and tap **+1**. The label should change
from **Count: 0** to **Count: 1**.

Repeat the bundle and prebuild steps before each native release and after
upgrading the SDK. Both platforms prefer `widget.hbc` when present. Omit
`--hbc` for source-only builds. The script removes old bytecode either way.

## Update the counter from the app

In your React Native app, use the `/app` entry point to write to the same store.

```ts
import { mergeWidgetState } from '@appsent-co/react-native-widget/app';

mergeWidgetState({ count: 5 });
```

The next snapshot reads five. `mergeWidgetState` changes top-level keys,
`setWidgetState` replaces the entire object, and `reloadWidget` requests a
refresh without changing data. All widget kinds share the underlying store.
The OS decides when a refresh appears.

## Share state and files

Use matching names to keep per-widget or per-instance data separate.
This example updates one profile in the app, watches it for changes from
widget actions, and displays a downloaded image.

```ts
// React Native app
import { createWidgetStore, saveWidgetAsset } from '@appsent-co/react-native-widget/app';

const profile = createWidgetStore('profile', 'alice');

export async function updatePhoto(localFileUri: string) {
  const photo = await saveWidgetAsset('alice.jpg', localFileUri);
  await profile.merge({ photo });
}

export function watchProfile() {
  return profile.subscribe(state => console.log(state.favorite));
}
```

```tsx
// Widget bundle
import { createWidgetStorage, Image } from '@appsent-co/react-native-widget';

export function Photo() {
  const profile = createWidgetStorage('profile', 'alice');
  const uri = profile.get<string | undefined>('photo');
  return uri ? <Image source={uri} style={{ width: 48, height: 48 }} /> : null;
}
```

- Omit the second name to share state across a widget kind. For different
  placements, supply a stable ID from configuration. Use `set` and `remove`
  inside actions. `setWidgetState` still replaces **all** namespaces.
- `profile.subscribe` returns an unsubscribe function. Call it on cleanup.
  `subscribeWidgetState` watches the whole store. The app reads the latest
  state again when it resumes.
- `createWidgetStorageAdapter(profile, { read, write })` connects an existing
  database. Use `pull()` to import a patch, `push()` to export once or
  `subscribe(onError)` to mirror snapshots while the app runs.
- Wait for the download to finish before copying a local file. Save the
  returned `widget-asset://` reference in state. `getWidgetAsset` resolves a
  local file URI and `removeWidgetAsset` deletes the managed copy.

Rebuild the native app and widget after upgrading. See
[Shared storage and assets](https://appsent-co.github.io/react-native-widget/data/shared-storage)
for a complete adapter, configuration, file limits and cleanup.

## Render data and handle taps

- **Layout** uses `View`, `Text` and `Image` with a [subset of React Native styles](https://appsent-co.github.io/react-native-widget/renderer/layout).
  Adapt to the available width, family and appearance with `useWidgetContext()`.
- **Interaction** uses `Button` with `defineAction` for state changes or `Link`
  to open a URL. Keep parameters JSON-serializable.
- **Network data** comes from a `defineLoader` function. Register its name with
  `registerWidget` and set `dataDriven: true` in the [Expo plugin](https://appsent-co.github.io/react-native-widget/expo-plugin).
  Render an empty state when `data` is absent. Gallery previews can render before the first request.
- **Refresh** defaults to taps and app updates. For background updates,
  choose [a delay, an interval or specific dates](https://appsent-co.github.io/react-native-widget/data/refresh).
  A native `Timer` updates its digits without rerunning the component.

## Edit widgets with Metro

Wrap the app's `metro.config.js` with `withWidget`.

```js
const { getDefaultConfig } = require('expo/metro-config');
const { withWidget } = require('@appsent-co/react-native-widget/metro');

module.exports = withWidget(getDefaultConfig(__dirname));
```

Call the following once at app startup, restart Metro, and open a development
build. The app stages each new widget bundle and asks the system to refresh.

```ts
import { enableWidgetHotReload } from '@appsent-co/react-native-widget/app';

if (__DEV__) enableWidgetHotReload();
```

Native configuration changes still require prebuild and a native rebuild.
See [Metro and hot reload](https://appsent-co.github.io/react-native-widget/development/metro)
and [Troubleshooting](https://appsent-co.github.io/react-native-widget/development/troubleshooting).

## Before shipping

Test a release build with Metro stopped. Check taps after the app exits,
offline data, multiple configurations, text scaling and resizing. Measure
extension memory with your images on a physical iPhone. See the
[release checklist](https://appsent-co.github.io/react-native-widget/development/release).

## Run the repository example

The [example](./example/README.md) registers a [counter](./example/widget/SampleWidget.tsx),
an [imported image](./example/widget/LogoWidget.tsx) and a [weather loader](./example/widget/WeatherWidget.tsx).
Start in a fresh checkout. Clean prebuild replaces generated native projects,
so save any manual iOS or Android edits first.

```sh
pnpm install --frozen-lockfile
pnpm build:pkg
cd example
pnpm build:widget --hbc
pnpm exec expo prebuild --clean
pnpm ios
# Or pnpm android
```

## Contribute

Run `pnpm test` and `pnpm typecheck` from the repository root. To verify a
packed install in an isolated app, run `node test/packed-example.mjs "$(mktemp -d)/widget-example"`
after `pnpm build:pkg`. The [native CI jobs](./.github/workflows/ci.yml) build
the app on both platforms and compare its embedded bytecode with the original.

Read the [widget host protocol](./protocol/PROTOCOL.md) for the runtime contract.
Use `pnpm docs` to preview the [documentation site](./docs/README.md).

### Publishing

Maintainers can preview the version in `packages/react-native-widget/package.json`
with `pnpm release:current --dry-run --ci --npm.skipChecks --no-github` on `main`.
See [Publish the library](./docs/docs/contributing.md#publish-the-library) for
the first release, npm authentication, GitHub tags and future version bumps.

## License

[MIT](./packages/react-native-widget/LICENSE) © Appsent. Vendored Yoga sources
include the [upstream license](./packages/react-native-widget/native/vendor/yoga/LICENSE).
