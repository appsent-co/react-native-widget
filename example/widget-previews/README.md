# Android widget picker previews

These PNGs are the **static picker previews** the Android widget gallery shows for
each widget (`sample.png`, `logo.png`, `weather.png`). They live here — in the
source tree, **not** in the generated `android/` — so they survive
`expo prebuild --clean`.

Each is wired from `app.json` via the widget's `androidPreviewImage`:

```jsonc
{ "name": "sample", "androidPreviewImage": "./widget-previews/sample.png" }
```

On every `expo prebuild`, the `@appsent-co/react-native-widget` config plugin
copies the file into `android/app/src/main/res/drawable-nodpi/<infoResource>_preview.png`
and adds `android:previewImage` to the widget's `appwidget-info` XML. The launcher
shows it on pre-API-35 launchers; on Android 15 / API 35+ the live
`setWidgetPreview` push (`publishWidgetPreviews()`) supersedes it. iOS renders its
WidgetKit gallery preview live, so this is Android-only.

## Regenerating after a widget's visuals change

The picker never runs widget code, so these are pre-rendered snapshots. Render
each widget (with its default props) to a PNG on a device/emulator using the
library's `WidgetPreviewRenderer`, then copy the output here. Temporarily add this
to a DEBUG entry point (e.g. `MainActivity.onCreate`) and run the app once:

```kotlin
// DEBUG only — renders each widget to filesDir/rnw-previews/<name>.png
listOf(
  Triple("sample", "sample", "{\"greeting\":\"Hello from app.json 👋\"}"),
  Triple("logo",   "logo",   "{}"),
  Triple("weather","weather","{}"),
).forEach { (widgetName, file, props) ->
  com.appsent.widget.WidgetPreviewRenderer.snapshot(this, widgetName, file, props)
}
```

Then pull and commit:

```bash
PKG=com.appsent.widgetexample
for f in sample logo weather; do
  adb exec-out run-as "$PKG" cat "files/rnw-previews/$f.png" > "example/widget-previews/$f.png"
done
```

Remove the snapshot snippet afterwards — it is a one-off capture tool, not part of
the app.
