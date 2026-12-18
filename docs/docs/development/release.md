---
title: "Release checklist"
description: "Build embedded widget assets and verify a native release with Metro stopped."
---

A release includes the app, the native provider or extension, and the widget
bundle. Package them together. Updating only the main app's JavaScript leaves
the embedded widget code unchanged.

## Build from the app root

```sh
npx expo install --check
node build-widget.mjs --hbc
npx expo prebuild
```

The script is in [Your first widget](../getting-started/your-first-widget.md).
If your build service runs prebuild, arrange for the bundle to exist before
that step. If you commit native projects, verify the staged resources before
building. Preserve any native edits before running a clean prebuild.

## Inspect each build

**iOS.** Archive the app with its WidgetKit extension and the shared App Group
provisioned for both targets. Inspect the extension resources for `widget.hbc`
and `widget.bundle.js`. Test the packaged app on a physical iPhone. A
simulator memory reading cannot establish the device's extension memory limit.

**Android.** From the generated `android` directory run
`./gradlew :app:assembleRelease` for a local release APK. Confirm the app
uses the signing configuration intended for distribution before uploading
anything. To compare an unsplit local APK with the original bytecode, run

```sh
unzip -p app/build/outputs/apk/release/app-release.apk assets/widget.hbc | cmp - ../widget/dist/widget.hbc
```

## Exercise the installed app

| Check | Expected result |
| --- | --- |
| Stop Metro and add each widget | A first snapshot or intentional loading view appears. |
| Close the app and tap twice | Both changes persist and the next snapshot reflects them. |
| Write from the app | The widget sees the patch and unrelated keys survive. |
| Tap with the app suspended, then resume | A subscription reports the latest scoped snapshot. |
| Replace a managed image and request a reload | The new image renders without embedding bytes in state. |
| Add two configurations and go offline | Each placement shows its own content or neutral fallback. |
| Resize and change appearance or text size | The main value stays readable and the button remains tappable. |
| Restore connectivity | A successful refresh replaces the cached data. |
| Remove and add the widget again | Setup works again without relying on an old placement ID. |

Test your largest images and longest labels. Profile the extension on a real
device and check Android launcher updates with minification enabled.
