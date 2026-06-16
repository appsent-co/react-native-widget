# RN Widget Example (Expo)

Expo app that demonstrates `@appsent-co/react-native-widget`: a home-screen
widget written in React, rendered headlessly through Hermes from a single
`widget.bundle.js` (the same bytes on iOS and Android), plus a host RN screen
that pushes fresh state into the widget via the `./app` API.

## Layout

- `App.tsx` — the host app screen. Uses the push API
  (`mergeWidgetState`, `reloadWidget`, `getWidgetState`,
  `isWidgetCenterAvailable`) from `@appsent-co/react-native-widget/app`.
- `widget/` — the widget UI (`SampleWidget`, `WeatherWidget`) bundled into
  `widget/dist/widget.bundle.js` by `scripts/build-widget.mjs`. This bundle is
  what Hermes evaluates inside the WidgetKit extension (iOS) / AppWidget host
  (Android) — it never runs in the app process.
- `ios/`, `android/`, `targets/` — all generated; do not edit by hand.
  `targets/widget` (the iOS WidgetKit extension) is scaffolded by the
  `@appsent-co/react-native-widget` config plugin, which composes
  `@bacons/apple-targets` internally.

## Quickstart

From the repo root, install the workspace once:

```sh
pnpm install
```

Then, in this directory:

```sh
pnpm build:widget   # esbuild → widget/dist/widget.bundle.js
pnpm prebuild       # builds the widget bundle, then `expo prebuild --clean`
pnpm ios            # build + run on an iOS simulator/device
# or
pnpm android        # build + run on an Android emulator/device
```

`pnpm prebuild` runs `build:widget` first, so the freshly built bundle is in
place when the config plugin copies it into the iOS target dir and the Android
assets. `build:widget` is the one-shot build used for the EMBEDDED bundle; for the
day-to-day edit loop use hot reload (below) instead of re-running it by hand.

## Hot reload

The widget bundle is built separately from Metro (a lean, RN-free esbuild build —
the headless Hermes host has no React Native), so editing a widget never enters
Metro's graph. We bridge that by mounting the widget dev server **on Metro itself**
(`metro.config.js` → `scripts/metroWidgetDevServer.mjs`): a single `expo start`
watches `widget/`, rebuilds, and serves the freshest bundle on Metro's own port
(`/__rnw/bundle.js`, `/__rnw/bundle.hbc`, `/__rnw/version`). No second process, no
second port.

`example/index.js` calls `enableWidgetHotReload()` in `__DEV__`, which polls that
endpoint (and hooks Metro Fast Refresh), stages the new bundle via the
`ReactWidgetCenter` native module, and asks the OS to re-render. So with a debug
build installed and `expo start` running, edit a file under `widget/` and the
placed widget updates.

To measure the widget host's **real memory footprint** in dev, stage Hermes
bytecode instead of JS source (bytecode skips the source parse/compile transient
that inflates the heap):

```js
// example/index.js
if (__DEV__) enableWidgetHotReload({ bytecode: true });
```

Metro then serves `/__rnw/bundle.hbc`, compiled with react-native's bundled,
version-matched `hermesc` so the bytecode matches the full DEBUG Hermes VM the
host runs. (It costs ~100–300 ms per edit; leave it off for the fast loop.)

## App Group

The widget and the host app share state through an iOS App Group, declared in
`app.json` under `ios.entitlements`:

```
group.com.appsent.widgetexample
```

The config plugin writes this group onto both the host-app entitlement and the
generated widget target, so the app's `mergeWidgetState(...)` and the widget's
storage read/write the same container. Keep the app group, the iOS
`bundleIdentifier` (`com.appsent.widgetexample`), and the Android `package`
(`com.appsent.widgetexample`) in sync if you fork this example.

## How the native side is wired (by the config plugin)

You list **one** plugin — `@appsent-co/react-native-widget` — and it composes
`@bacons/apple-targets` internally. During `expo prebuild` it:

- **iOS** — scaffolds `targets/widget/` (`expo-target.config.js`, `index.swift`,
  `pods.rb`, `Info.plist`), lets apple-targets turn it into the WidgetKit
  extension target, attaches `RNWidget` (the React-free renderer) to the widget
  target (via `pods.rb`) **and** the host app (Podfile) plus `RNWidgetReactCenter`
  (the React-Core push module) to the app **only**, raises the Podfile iOS
  platform to 17.0 (the pod's floor), and copies `widget.bundle.js` into the target.
- **Android** — includes the `RNWidget` library module
  (`androidNativeProjectPath: "../../android"`) as `:react-native-widget`, adds
  the `implementation` dependency, registers `RNWidgetReactPackage` in
  `MainApplication`, injects the `kotlin-serialization` plugin classpath the
  library needs, generates one AppWidget `<receiver>`/provider (plus its
  `appwidget-provider` info xml) **per entry in the unified `widgets` option**,
  and copies the bundle into `assets/`.

The plugin's **`widgets`** option is the single source of truth: each entry —
declared once — generates the iOS `Widget` (in the synchronized
`targets/widget/index.swift`, regenerated every prebuild) **and** the Android
`<receiver>`/provider. Every widget needs a unique **`name`** that matches its
`registerWidget(Component, name)` call (the join key the native render uses to
look up the component; `displayName` is only the gallery label). This example
lists **three**: **Sample** (`name: "sample"`, static, with `props`), **Logo**
(`name: "logo"`, static, imported PNG), and **Weather** (`name: "weather"`,
`dataDriven: true`) — the last runs its loader through `loadAndRender` (loader →
`await fetch(...)` → render with the loaded data) instead of a static render.
Identities are derived from `name` (iOS kind `RNW<Name>Widget`, Android class
`Rnw<Name>WidgetProvider`); override with `iosKind` / `androidClassName`.

Both `nativePodPath: "../../"` and `androidNativeProjectPath: "../../android"`
point at the monorepo root, where the native module currently lives. A published
consumer would drop both overrides (the defaults point inside the installed
package).

### Native version floors (`expo-build-properties`)

The native runtime has hard minimums, set via the `expo-build-properties` plugin
in `app.json`:

- **iOS `deploymentTarget: "17.0"`** — WidgetKit + the RNWidget pod require
  iOS 17. (The config plugin raises the *Podfile* platform, but the host **app
  target's** deployment target must be raised here too.)
- **Android `minSdkVersion: 31`** — the RNWidget library is API 31+ (RemoteViews
  runtime sizing), so the app's `minSdk` must be ≥ 31 or the manifest merge fails.

These are real requirements of the library — a consuming app must set the same
floors.

## Before a native build

1. **`ios.appleTeamId`** — `@bacons/apple-targets` needs your Apple Team ID to
   sign the generated widget extension. Add it under `expo.ios` in `app.json`
   (find it in Xcode → Signing & Capabilities). Without it `prebuild` still runs
   but `expo run:ios` fails to sign the second target.
2. **Converge versions** — this monorepo pins `react-native@0.83.6` (Expo SDK 55)
   and `react@19.1.0`. RN 0.83.6 peer-wants `react@^19.2.0`, so `pnpm install`
   prints a benign peer warning (pre-existing repo state). Run
   `npx expo install --check` in this directory to confirm every `expo-*` package
   matches the SDK before building.

## Requirements

- iOS: Xcode 16+ (the widget target is an Xcode 16 synchronized folder) and a
  real device or simulator. Deployment target is iOS 17.0.
- Android: a recent emulator/device (API 31+).
- The app→widget push API (`App.tsx`) requires the `ReactWidgetCenter` native
  module. The screen guards every call with `isWidgetCenterAvailable()` and shows
  the status, so it degrades gracefully when the module isn't linked.

> **Verified end-to-end on both platforms (Xcode 26.5 / Java 21, simulator +
> emulator):**
> - **iOS** — `pnpm prebuild` → `pod install` → `xcodebuild` builds
>   `RNWidgetExample.app` + the embedded `widget.appex`; it **installs, launches**,
>   the **home-screen widget renders** the React `SampleWidget` (greeting + live
>   count + `+1`) and the data-driven `WeatherWidget` (live `fetch`) through
>   Hermes → Yoga → SwiftUI, reusing RN's single Hermes, and the app shows
>   **`ReactWidgetCenter: available`**.
> - **Android** — `./gradlew :app:assembleDebug` builds the APK; it **installs,
>   launches, renders**, and shows **`ReactWidgetCenter: available`**.
>
> Set `ios.appleTeamId` for a signed device / `expo run:ios` build.

### Two notes that a real run surfaced

- **`@expo/dom-webview` is excluded from autolinking** (`package.json` →
  `expo.autolinking.exclude`). pnpm resolved it to an SDK-56 build inside this
  SDK-55 app; its Android code references a 56-only `expo-modules-core` class
  (`AnyTypeCache`) and the app **crashed at launch** (`ClassNotFoundException`).
  The example uses no Expo DOM components, so it's excluded. The root
  `package.json` also pins Expo to the 55 line (`expo` devDep + pnpm `overrides`)
  so the whole workspace is one SDK.
- The **push module** ships as its own iOS pod (`RNWidgetReactCenter`, React-Core)
  and Android package (`RNWidgetReactPackage`) so React never enters the widget
  extension — see `RNWidget.podspec` / `RNWidgetReactCenter.podspec`.
