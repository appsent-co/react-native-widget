---
title: "Troubleshooting"
description: "Diagnose missing widgets, stale snapshots, action failures and build errors."
---

Start with the [counter](../getting-started/your-first-widget.md) and a
native build. Test one change at a time on a placed widget. The example gallery
can observe shared state, but only a placed widget exercises the native provider.

## The widget is missing from the picker

- Launch the app after installation. Search for the app name in the picker.
- Check that `expo.plugins` contains the widget plugin once and at least one
  widget. Rebuild after changing the list.
- On iOS, inspect the built app for `PlugIns/widget.appex` and confirm that
  the target supports a family available on the device.
- On Android, inspect the receiver in `AndroidManifest.xml` and its provider
  XML under `res/xml`.

## The widget renders an old label

Rebuild the widget first, then run Expo prebuild and rebuild the app.
Check the timestamps in `widget/dist` and in the native target. A leftover
`widget.hbc` takes priority over newer JavaScript. The
[build script](../getting-started/your-first-widget.md#2-bundle-the-entry)
removes stale bytecode. In development, also check the
[Metro version endpoint](./metro.md#options).

## Tapping does nothing

1. Use `Button action={increment()}` with the action registered at module scope.
   Function-valued props are dropped during serialization.
2. Check the data with `getWidgetState()` in the app. If it changed, the
   action succeeded. Wait for the OS refresh and verify the component reads
   the same key.
3. If the value is unchanged, check for a thrown error or a non-serializable
   return value. On iOS, verify the same App Group on both signed targets.
   Keep ad hoc signing enabled in the simulator.

## The loader never finishes

Confirm `dataDriven: true` in the plugin and `loader` in `registerWidget`.
The Android provider should override `isDataDriven()`. A provider created
before the change can still have the old value. Check connectivity and
[request limits](../data/loaders.md#fetch-limits), then inspect the numeric
HTTP status. During gallery previews the host may intentionally skip the loader.

## Native module or build errors

| Symptom | Check |
| --- | --- |
| `ReactWidgetCenter` unavailable | Import `/app` in the React Native app. Rebuild the native app after adding the package. |
| Duplicate Android package | Remove obsolete manual registration if autolinking is active. Inspect `MainApplication.kt`, `settings.gradle` and `app/build.gradle`. |
| Duplicate Yoga symbols or mismatched headers | Use the current podspec with React Native's Yoga pod. Check for old manual Yoga source entries and reinstall pods. |
| Hermes cannot load the bundle | Recompile with the consuming app's compiler, then prebuild again. As a diagnostic, omit `--hbc` and rebuild from source. |
| Only a minified Android build fails | Verify the packaged consumer rules reached the app's release build. Check WorkManager startup and loader execution separately. |

For a bug report, include the platform, SDK and package versions, build mode,
a minimal widget and the steps to reproduce the failure.
