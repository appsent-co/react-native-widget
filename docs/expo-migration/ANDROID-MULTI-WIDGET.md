# Android multi-widget + data-driven Weather widget — design contract

Goal: Android shows BOTH widgets like iOS — the default `SampleWidget` AND the
data-driven `WeatherWidget` (which `await fetch(...)`s live weather). Today the
plugin emits one Android `<receiver>`/provider (the default, static render).

Conform to every name/shape below. Authoritative reference shapes:
- iOS loader ctx: `RNWidgetRuntime.loadAndRender` builds
  `{"storage":<storage>,"width":W,"height":H,"widget":"weather"}`.
- `HermesWidgetHost(context, bundleAssetName, widgetName?)` already supports a
  `widgetName` and `loadAndRender(props,w,h,storageJson,ctxJson,deadlineMs)`.
- `WidgetHost` is an interface: `render` (required), `invokeAction`/`readPolicy`
  (defaulted). `AssetWidgetHost` is a non-JS impl.

## Group A — library (Android data-driven render path)

`android/src/main/java/com/appsent/widget/`:

1. **`WidgetHost.kt`** — add `loadAndRender` to the interface with a static-render
   default (so `AssetWidgetHost` and any non-JS host inherit it):
   ```kotlin
   /** Data-driven render: run the widget's async loader (which may fetch), then
    *  render with the loaded data injected. Hosts without a JS runtime fall back
    *  to a plain [render]. Blocks on the network, so call OFF the main thread. */
   fun loadAndRender(
       props: String, widthDp: Int, heightDp: Int,
       storageJson: String, ctxJson: String, deadlineMs: Int = 20_000,
   ): String = render(props, widthDp, heightDp, storageJson)
   ```

2. **`HermesWidgetHost.kt`** — make its existing `loadAndRender` an `override`,
   matching the interface signature (props, widthDp, heightDp, storageJson, ctxJson,
   deadlineMs). DROP the `= DEFAULT_DEADLINE_MS` default value (a Kotlin override
   cannot redeclare a default; the interface provides it). Keep the body
   (nativeLoadAndRender) unchanged. `DEFAULT_DEADLINE_MS` stays as a companion const.

3. **`BaseWidgetProvider.kt`** — add two `protected open` hooks + branch the render:
   ```kotlin
   /** Data-driven widgets (those with a `defineLoader`) run loadAndRender (loader →
    *  fetch → data → render) instead of a static render. Default: static. */
   protected open fun isDataDriven(): Boolean = false
   /** The registered widget name, threaded into the loader ctx (`ctx.widget`).
    *  Null = the default widget. */
   protected open fun widgetName(): String? = null
   ```
   In `renderToWidget`, replace the single `host.render(...)` call with:
   ```kotlin
   val serialized = if (isDataDriven()) {
       val ctx = buildString {
           append("{\"storage\":").append(storage)
           append(",\"width\":").append(w)
           append(",\"height\":").append(h)
           widgetName()?.let { append(",\"widget\":\"").append(it).append("\"") }
           append("}")
       }
       host.loadAndRender(rootProps(appContext), w, h, storage, ctx)
   } else {
       host.render(rootProps(appContext), w, h, storage)
   }
   ```
   Do NOT change onUpdate/refresh-policy/action paths. (RefreshScheduler already
   schedules per the widget's policy, read via host.readPolicy — the weather
   provider's host carries `widgetName="weather"`, so its policy is the periodic one.)

   Do NOT touch `example.old/` (its `ExampleWidgetProvider` keeps using the static
   render via the inherited defaults).

## Group B — plugin (emit N Android widgets)

`plugin/src/withWidget.ts` + `plugin/templates/android-widget/`:

1. **`WithWidgetProps`** — add:
   ```ts
   /** Android home-screen widgets to generate (one <receiver>/provider/info-xml
    *  each). Defaults to a single default-widget entry derived from
    *  androidWidgetProvider / androidWidgetInfoResource (back-compat). */
   androidWidgets?: Array<{
     /** Provider class simple name, e.g. "RnwWidgetProvider". */
     className: string;
     /** Registered widget name (omit for the default widget). */
     name?: string;
     /** True for data-driven widgets (run the loader/fetch). */
     dataDriven?: boolean;
     /** appwidget-provider xml resource name. Defaults to a per-class value. */
     infoResource?: string;
     /** Gallery description. */
     description?: string;
   }>;
   ```
   `normalizeOpts`: if `androidWidgets` absent, default to
   `[{ className: <last segment of androidWidgetProvider>, infoResource: androidWidgetInfoResource, description: "React-rendered widget" }]`.
   For each spec, resolve: `fqcn = <android.package>.<className>`;
   `infoResource = spec.infoResource ?? snake(className)` (e.g.
   `rnw_weather_widget_provider` → keep it simple: default `${className_snake}_info`);
   `descriptionStringName = ${infoResource}_description`.

2. **`withWidgetReceiverAndroid`** — loop the widgets: add one `<receiver>` per spec
   (android:name=fqcn, exported=true, APPWIDGET_UPDATE intent-filter, meta-data
   `android.appwidget.provider` → `@xml/<infoResource>`). Keep idempotent (skip a
   receiver whose android:name already present). Keep the INTERNET permission.

3. **`withWidgetGeneratedAndroid`** — loop the widgets: for each, generate
   `java/<pkgPath>/<className>.kt` (generate-if-missing) from the provider template,
   one `res/xml/<infoResource>.xml` (from the info template), and merge a
   `<string name="<descriptionStringName>">…</string>`. The loading layout
   (`rnw_widget_loading.xml`) + `widget_loading` string are shared (write once).
   Copy the bundle into assets once.

4. **Templates**:
   - `RnwWidgetProvider.kt.tmpl` — placeholders:
     ```kotlin
     package <package>
     import android.content.Context
     import com.appsent.widget.BaseWidgetProvider
     import com.appsent.widget.HermesWidgetHost
     import com.appsent.widget.WidgetHost

     class <className> : BaseWidgetProvider() {
         override fun createHost(context: Context): WidgetHost =
             HermesWidgetHost(context, "widget.bundle.js"<widgetNameArg>)
     <dataDrivenOverrides>}
     ```
     - `<widgetNameArg>` = `` (default) or `, "weather"`.
     - `<dataDrivenOverrides>` = `` (default) or, for data-driven (4-space indent):
       ```
           override fun isDataDriven(): Boolean = true
           override fun widgetName(): String = "weather"
       ```
   - `rnw_widget_info.xml` — change `android:description="@string/widget_description"`
     to `"@string/<descriptionResource>"` (placeholder), so each widget's info xml
     points at its own description string.

## Group C — example + docs

- `example/app.json` — set the plugin's `androidWidgets`:
  ```json
  "androidWidgets": [
    { "className": "RnwWidgetProvider" },
    { "className": "RnwWeatherWidgetProvider", "name": "weather", "dataDriven": true,
      "description": "Live weather (React + fetch)" }
  ]
  ```
- `example/README.md` — note Android now emits both the Sample + Weather widgets.

## Verify (JS-level — MUST stay green)

`pnpm build:plugin && pnpm typecheck:plugin && pnpm test` (the plugin smoke test
calls `withWidget` WITHOUT `androidWidgets` → the back-compat single-widget default
→ still registers `mods.android.manifest` + `mods.android.dangerous`). The Android
Gradle build + on-emulator render of both widgets is verified separately by the
integrator (needs the SDK + emulator).
