---
title: "iOS and WidgetKit"
description: "Set up the extension and App Group, then verify actions and snapshot appearance."
---

The config plugin uses `@bacons/apple-targets` to create one WidgetKit
extension. It hosts every widget in your Expo config. Use a native app build,
install it, and launch the app before looking for its entries in the gallery.

The app and extension have separate deployment targets. For example, an app
targeting iOS 16.4 can embed the iOS 17 extension. On iOS 16, the app can
still write shared state and reload calls return immediately. WidgetKit uses
the extension on iOS 17 and later. Keep the extension target at 17.0 or above
in `expo-target.config.js` if you manage an existing scaffold.

## App Groups and signing

The app and extension run in separate processes. Both need access to the
same App Group for shared state, saved snapshots and development bundles.

1. Set `expo.ios.bundleIdentifier`. For physical devices, set `expo.ios.appleTeamId`
   to the team that owns the App Group.
2. Provision the same group for both targets. The default for
   `com.example.counter` is `group.com.example.counter`.
3. Open the generated workspace in Xcode and compare the app and widget
   entitlements. Check the `RNWAppGroup` value in both property lists.
4. Keep local signing enabled on the simulator. A fully unsigned extension
   can render the first snapshot and still fail to save a tap.

## Generated files

| File under `targets/widget/` | Purpose |
| --- | --- |
| `index.swift` | Generated widget bundle, widget kinds, intent fields and timeline providers. Edit the Expo config to change these. |
| `expo-target.config.js` | Target name, deployment target, frameworks and group entitlement. |
| `Info.plist` | Extension metadata and App Group identifier. |
| `pods.rb` and `RNWidgetLink.mm` | CocoaPods runtime dependency and C++ linkage. |
| `widget.bundle.js` and optional `widget.hbc` | Resources copied from your widget build. |

The app links `RNWidgetReactCenter` for calls from React Native. The extension
links the `RNWidget` renderer and uses the matching Hermes, JSI and Yoga pods.
After changing native dependencies, reinstall the pods and build the workspace.

## Families

The plugin accepts `systemSmall`, `systemMedium`, `systemLarge`,
`systemExtraLarge`, `accessoryCircular`, `accessoryRectangular` and
`accessoryInline`. Choose families available on the devices you target.
Use `useWidgetFamily()` for a different composition and `useWidgetContext()`
to check the actual dimensions.

## Appearance

The provider can prepare light and dark snapshots in a single run. On iOS 18+
you can opt content into the accent group with `accentable`. For an image,
`widgetAccentedRenderingMode` accepts `accented`, `desaturated`,
`accentedDesaturated` or `fullColor`. Check readability when the system
tints the widget or removes the full-color background.

## Actions

A `Button` tap invokes `RNWidgetActionIntent` in the extension. The handler
persists its changes and requests a new timeline. If a counter stays unchanged,
check the App Group and [action registration](../data/actions.md) before
debugging the component.
