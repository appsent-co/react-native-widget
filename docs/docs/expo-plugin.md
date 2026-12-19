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
| `bundlePath` | `widget/dist/widget.bundle.js` relative to the app root, or an absolute path. A sibling `widget.hbc` takes priority at runtime. |
| `appGroup` | `group.<ios.bundleIdentifier>` for shared iOS storage. |
| `iosWidgetTargetName` | `widget`. Names the target and directory under `targets/`. |
| `iosWidgetDisplayName` | `RN Widget`. The extension's display name. |
| `iosDeploymentTarget` | `17.0`. Applies only to the extension. The app keeps its own deployment target. |
| `nativePodPath` | `../node_modules/@appsent-co/react-native-widget` relative to `ios/`. |
| `manageAppleTarget` | `true`. Set to `false` if you own the extension, pods and bundle staging. The plugin still configures the app's shared group. |
| `androidNativeProjectPath` | Unset. Only supply a manual Gradle project path if you disabled React Native autolinking for this package. |

## What changes on prebuild

The plugin stages the bundle for both platforms. It regenerates
`targets/widget/index.swift`, updates the extension plist with the Expo app version,
build number and font registrations, and writes
Android provider classes only when missing. Review the generated files when
changing props, loaders, names, configuration or the App Group. For a project
with disposable native directories, a clean prebuild regenerates Android
providers. Preserve any manual edits first. The iOS `targets/` directory is
outside the generated `ios/` project.
