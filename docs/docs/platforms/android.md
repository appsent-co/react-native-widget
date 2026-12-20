---
title: "Android and RemoteViews"
description: "Inspect generated providers, launcher previews, responsive sizes and WorkManager refreshes."
---

Android launchers host a RemoteViews tree built by the app's widget provider.
The app supports API 24+. Generated receivers use `@bool/rnw_widgets_enabled`
to stay disabled below API 31. Use the same attribute for manual providers
with `android:enabled="@bool/rnw_widgets_enabled"`. Use a native build with Hermes and
React Native autolinking.

## Generated providers

For a widget named `counter`, inspect the following files under
`android/app/src/main/` after prebuild.

- `java/<package>/RnwCounterWidgetProvider.kt` chooses the registration, props
  and data-loading mode.
- `res/xml/rnw_counter_widget_provider_info.xml` defines the launcher metadata,
  preview and resize behavior.
- `AndroidManifest.xml` registers the receiver. `assets/` contains the bundle.

An existing Kotlin provider survives ordinary prebuild. Review it after
changing config. If you see duplicate package errors, check for leftover
manual registration in `MainApplication.kt` and explicit Gradle links from a
previous setup.

## Resizing and previews

A launcher can supply several widget dimensions. The host keeps up to four
distinct sizes and shares loaded data across the resulting snapshots.
For each size the host renders light and dark appearances in a single Hermes
session. The launcher selects the appropriate layout on night mode changes.
Use `width` and `height` from `useWidgetContext()` to choose what fits.
Widths below 280 dp use `systemSmall`. Wider widgets use `systemMedium`
until they reach 290 dp tall, then `systemLarge`.

Custom text and images share the parcel budget across sizes and distinct
appearances. Look for `rnwidget` warnings in Logcat showing requested and
actual pixels. A result of 0×0 means the image could not be displayed.

Supply a static PNG with `androidPreviewImage` in the widget config. On
Android 15 and later the app can also request a rendered picker preview.
Call this once after startup. The system can rate-limit preview updates.

```ts
import { publishWidgetPreviews } from '@appsent-co/react-native-widget/app';

publishWidgetPreviews();
```

## Configuration activity

Set `androidConfigureActivity` to an activity declared in your app's manifest.
Your app supplies the screen. Read the placement ID from
`AppWidgetManager.EXTRA_APPWIDGET_ID`, collect the choice and persist it with
`WidgetStorage` from `com.appsent.widget`.

```kotlin
val settings = JSONObject().put("city", city).toString()
WidgetStorage(applicationContext).saveWidgetConfig(appWidgetId, settings)
```

Request an update for the configured placement, return `RESULT_OK` with its
widget ID, then finish the activity. Return a canceled result if setup stops.
Saved values override the defaults from `configParams`. Removal clears the
placement's configuration and snapshots.

## Network and background work

Data-driven providers enqueue network-constrained WorkManager jobs. The
launcher can show a previous snapshot or the component's initial state while
waiting. Test the minified app with Metro stopped and verify a second refresh.
See [Release checks](../development/release.md) for the build commands.
