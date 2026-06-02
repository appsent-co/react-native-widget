# @appsent-co/react-native-widget

Build home-screen **widgets** in React. A custom `react-reconciler` renderer (sibling to
[react-native-watchos](../react-native-watchos)) that renders the React Native `View`/`Text`
API to native widget hosts — **Android first** (raw RemoteViews + Yoga), iOS (WidgetKit) later.

Not Fabric: a widget produces one tree and exits, with **no live JS at display time**. The
renderer keeps the tree in JS, serializes it to a runtime-independent JSON snapshot, and a
native adapter translates that snapshot to the platform's widget primitives.

## Status

| Phase | What | State |
|---|---|---|
| 0 | React → serialized-tree core (host config, serializer, one-shot render, `View`/`Text`) | ✅ done, Node-verified |
| 1a | Android module: serialized JSON → RemoteViews adapter + example widget | ✅ scaffold builds (APK) |
| 1b | Native Yoga (JSI) layout pass + Hermes host (run the JS bundle headlessly) | next |
| 2 | `defineAction` + codegen, Button/Toggle/Link | — |
| 3 | `WidgetStorage` (DataStore) + reload loop | — |

## The JS core (Phase 0)

The reconciler runs in plain Node — no native code needed to test it.

```bash
pnpm install
pnpm test        # renders View/Text trees, asserts the serialized output (18 checks)
pnpm typecheck
```

`renderWidgetOnce(<App/>)` returns a `SerializedNode[]`: a plain-JSON tree of
`{ tag, kind: 'element'|'text', type, props, children }`. Function props (e.g. `onPress`) are
dropped — interaction flows through serializable action descriptors, not live callbacks.

## The Android example (Phase 1a)

A runnable Android app that renders a **sample serialized tree** (the exact JSON the JS
serializer emits, in `app/src/main/assets/sample-widget.json`) through the real RemoteViews
adapter. No Hermes yet — `AssetWidgetHost` stands in for `HermesWidgetHost` (Phase 1b); the
rest of the pipe (provider → host → renderer → RemoteViews → home screen) is real.

```bash
cd example/android
./gradlew :app:assembleDebug                      # build
./gradlew :app:installDebug                        # install on a running emulator/device
# then long-press the home screen → Widgets → WidgetExample → add it
```

Requires an Android SDK (set `sdk.dir` in `example/android/local.properties` or `ANDROID_HOME`),
minSdk **31** (Android 12 — needed for runtime RemoteViews sizing/margins).

### Layout: raw RemoteViews, not Glance

The adapter maps the flex tree to RemoteViews primitives (`android/src/main/res/layout/`):
`View` flow → `LinearLayout` (`rnw_column`/`rnw_row`), `View` with absolute children →
`FrameLayout` (`rnw_box`), `Text` → `TextView` (`rnw_text`), composed via `addView`. Concrete
sizes/positions come from the JS-side Yoga pass in Phase 1b (API 31 `setViewLayout*`).

## Layout

```
src/                     JS renderer core (Phase 0)
android/                 Kotlin library: SerializedNode JSON → RemoteViews
  src/main/java/com/appsent/widget/
  src/main/res/layout/   the RemoteViews primitive palette
  src/main/cpp/          Hermes JNI host (Phase 1b, not yet wired)
example/android/         runnable demo app (renders the sample asset)
```
