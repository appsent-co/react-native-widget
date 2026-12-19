---
title: "Installation"
description: "Add the widget package and config plugin to an existing Expo SDK 58 app."
---

Start with an existing Expo app that runs on your target device or simulator.
The config plugin adds native code to the project, so you need a native build.

## Requirements

| Part | Release target |
| --- | --- |
| Expo | SDK 58. The example uses 58.1.4. |
| React Native | 0.88 with Hermes. The example uses 0.88.2. |
| React | 19.3. The example uses 19.3.0. |
| iOS | iOS 16.4 for the example app, iOS 17+ for the extension. Use Xcode and CocoaPods. |
| Android | Android 7 (API 24) for the app, Android 12+ (API 31) for widgets. The example builds with Android SDK 37 and JDK 21. |

Use the [example app](https://github.com/appsent-co/react-native-widget/tree/main/example)
to try the library before integrating it. Older Expo versions and manual native
integration are outside this release's tested setup.

## Install the dependencies

From the app directory, run

```sh
npm install @appsent-co/react-native-widget
npx expo install expo-build-properties
npm install --save-dev esbuild@0.24.2
npx expo install --check
```

The widget uses esbuild to create a standalone bundle. React Native supplies
the matching Hermes compiler. Keep the widget's React version aligned with
your app.

## Configure the native targets

Merge these fields into `app.json`. Keep your existing name, slug, other
plugins and higher deployment targets. Replace the example identifiers with
your own. If a plugin is already listed, edit its options in place.

```json title="app.json"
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

- **iOS** creates a WidgetKit extension under `targets/widget`. For device
  builds, set `expo.ios.appleTeamId` and provision the App Group
  `group.<ios.bundleIdentifier>` for both targets. See [iOS setup](../platforms/ios.md).
- **Android** generates a provider and registers it in the manifest.
  The library uses React Native autolinking. See [Android setup](../platforms/android.md).

## Before prebuild

The plugin copies the widget bundle into your native targets during prebuild.
[Create the counter and its bundle](./your-first-widget.md) first.
If you generate an app for CI, run the same bundling step before native generation.
