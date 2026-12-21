---
title: "Expo config plugin"
description: "Configure the widget list, bundle path, native names, previews and target generation."
---

Configure `@appsent-co/react-native-widget` once in `expo.plugins`. Put
every entry in the same `widgets` array. The [installation guide](./getting-started/installation.md)
covers deployment targets and app identifiers.

```json title="One entry in expo.plugins"
[
  "@appsent-co/react-native-widget",
  {
    "widgets": [
      {
        "name": "counter",
        "displayName": "Counter",
        "description": "Track a count from your home screen.",
        "families": ["systemSmall", "systemMedium"]
      },
      {
        "name": "weather",
        "displayName": "Forecast",
        "dataDriven": true,
        "configParams": [{ "name": "city", "title": "City", "default": "Paris" }]
      }
    ]
  }
]
```

## Per-widget options

| Option | Meaning |
| --- | --- |
| `name` | Required unique registration name. Match `registerWidget` exactly. |
| `displayName` | Picker label. Defaults to `RN` followed by the generated name. |
| `description` | Text shown with the widget in the picker. |
| `props` | JSON props for a static render. For data-driven widgets use configuration or storage as loader inputs. |
| `dataDriven` | Set to `true` to run the [registered loader](./data/loaders.md) before rendering. Defaults to `false`. |
| `configParams` | [Fields](./data/configuration.md) with `name`, `title`, optional `type` and optional `default`. |
| `families` | Nonempty list of supported [iOS families](./platforms/ios.md#families). Defaults to `["systemMedium"]`. |
| `iosKind` | Stable WidgetKit identifier. A kind such as `Daily Schedule` uses a separate generated Swift type. For `counter` the default is `RNWCounterWidget`. |
| `androidSize` | Default grid dimensions in cells, with optional resize bounds. For example, `{ width: 2, height: 2, maxWidth: 4, maxHeight: 4 }`. Set `minWidth` and `minHeight` to allow shrinking below the initial size. Launchers approximate resize limits in dp. |
| `androidClassName` | Kotlin provider class name without a package prefix. Defaults to `RnwCounterWidgetProvider` for `counter`. |
| `androidInfoResource` | Android XML resource name without a file extension, such as `rnw_counter_widget_provider_info`. |
| `androidPreviewImage` | Preview asset path, absolute or relative to the app root. |
| `androidConfigureActivity` | Fully qualified or relative name of an app-provided Android configuration activity. |

Two spellings such as `daily-goal` and `daily_goal` can produce the same
native class. Choose distinct names or supply explicit overrides.

## Plugin options

These apply to the whole app and sit alongside `widgets`.

| Option | Default and behavior |
| --- | --- |
| `widgets` | Required nonempty array. |
| `fonts` | Array of paths to static .ttf or .otf files named after their PostScript faces. Paths are absolute or relative to the project. |
| `entry` | Optional app-relative widget entry, for example `widget/index.tsx`. Prebuild builds source and bytecode before staging. Omit to stage existing assets. When set, `bundlePath` must end in `widget.bundle.js`. |
| `maxImageBytes` | Optional byte limit on all generated image modules including inline base64. Applies to builds and checks. |
| `bundlePath` | `widget/dist/widget.bundle.js` relative to the app root, or an absolute path. A sibling `widget.hbc` takes priority at runtime. |
| `appGroup` | `group.<ios.bundleIdentifier>` for shared iOS storage. |
| `iosWidgetBundleIdentifier` | Full identifier or a suffix such as `.legacy` appended to the app identifier. Omit to use the Apple target default. |
| `iosWidgetTargetName` | `widget`. Names the target and directory under `targets/`. |
| `iosWidgetDisplayName` | `RN Widget`. Sets the built extension's display name. Existing generated targets update on the next prebuild. |
| `strictIosTargets` | Defaults to `false`. Set to `true` to fail iOS prebuild if `targets/` contains directories besides `iosWidgetTargetName`. The plugin names the directories and leaves them in place. Keep this off for apps with other Apple targets. |
| `iosDeploymentTarget` | `17.0`. Applies only to the extension. The app keeps its own deployment target. |
| `nativePodPath` | `../node_modules/@appsent-co/react-native-widget` relative to `ios/`. |
| `manageAppleTarget` | `true`. Set to `false` if you own the extension, pods and bundle staging. The plugin still configures the app's shared group. |
| `androidNativeProjectPath` | Unset. Only supply a manual Gradle project path if you disabled React Native autolinking for this package. |

## Localize the picker

Both `displayName` and `description` accept a string or a locale map such as
`{ en: 'Today', fr: "Aujourd’hui", 'pt-BR': 'Hoje' }`. English is the fallback
when available, otherwise the first entry is used. The plugin generates
`RNWidget.strings` in the extension and `rnw_picker.xml` in Android resources.

## What changes on prebuild

With `@bacons/apple-targets` 5.0.0, prebuilding over an existing extension
can fail in `removeFromProject`. Save manual native changes before running
`npx expo prebuild --clean`, which recreates the native directories.

The extension plist uses literal versions for EAS. The build number comes from
`EAS_BUILD_IOS_BUILD_NUMBER`, then `ios.buildNumber`, then `1`. When using
remote versioning, check that the archived app and extension have matching
`CFBundleVersion` values. Review an existing `PrivacyInfo.xcprivacy` manually.
The plugin only creates it when missing.


The plugin stages the bundle for both platforms. It regenerates
`targets/widget/index.swift`, updates the extension plist with the Expo app version,
build number and font registrations, and writes
Android provider classes only when missing. Review the generated files when
changing props, loaders, names, configuration or the App Group. For a project
with disposable native directories, a clean prebuild regenerates Android
providers. Preserve any manual edits first. The iOS `targets/` directory is
outside the generated `ios/` project.

The plugin updates the deployment target and App Group in its generated
`expo-target.config.js` and manages the extension identifier override.
It replaces changed files atomically and leaves unchanged files alone.
