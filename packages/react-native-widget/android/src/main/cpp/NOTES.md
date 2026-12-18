# Hermes JNI host (Phase 1b-i — implemented)

`HermesWidgetHost.cpp` boots a one-shot Hermes runtime in the app process to run
the JS bundle headlessly and return the serialized tree. Build/run verified on
Android (arm64) emulator: a real React render → `SerializedNode[]` JSON.

## Flow
`HermesWidgetHost.render(props)` → JNI `nativeRender(bundle, props, name)` → C++:
1. `makeHermesRuntime(RuntimeConfig.Builder().withMicrotaskQueue(true))`.
2. Install `console` (→ logcat via `__RNW_log`) + scheduling globals.
3. `evaluateJavaScript(bundle)` — JS *source* (Hermes auto-detects bytecode too,
   so a future `.hbc` precompile drops in unchanged). `drainMicrotasks()`.
4. Call `globalThis.__RNW_WIDGET_RENDER(propsJson, name?)` → tree JSON string.
   `drainMicrotasks()`, then discard the runtime (one-shot).

Payloads cross JNI as UTF-8 `byte[]` (not `jstring`) — `GetStringUTFChars`
yields modified UTF-8/CESU-8, which Hermes misreads (emoji break).

## Build wiring (`android/build.gradle`)
- Hermes/JSI come from **prefab**, reusing the libs an RN app already ships:
  - `com.facebook.hermes:hermes-android:0.14.1` → prefab pkg **`hermes-engine`**,
    module **`hermesvm`** (`libhermesvm.so`) + `<hermes/*>` headers.
  - `com.facebook.react:react-android:0.83.6` → prefab pkg **`ReactAndroid`**,
    module **`jsi`** (`libjsi.so`) + `<jsi/*>` headers. `hermes.h` `#include`s
    `<jsi/jsi.h>`, and `libhermesvm.so` NEEDs `libjsi.so` + `libfbjni.so`
    (fbjni arrives transitively; we don't link it). Versions are a matched pair.
- `buildFeatures.prefab true`, `externalNativeBuild.cmake`, `ndkVersion 27.0.12077973`.
- **`-DANDROID_STL=c++_shared`** (defaultConfig.externalNativeBuild.cmake.arguments):
  the prefab libs require the shared STL; AGP's CMake default `c++_static` fails
  prefab matching (`CXX1212`).
- App `packaging.jniLibs.pickFirsts` the prefab `.so` (the lib re-bundles them
  and the app pulls them transitively → duplicate at merge).

## Yoga layout engine (Phase 1b-ii)
`installYogaLayout` exposes `globalThis.__RNW_YOGA_LAYOUT(ir) -> Frame[]`, called
by the JS layout pass (src/layout). It maps the neutral Yoga IR -> the Yoga C
API (`YGNodeNew/StyleSet*/InsertChild/CalculateLayout/LayoutGet*`), mirroring
`test/yogaExecutorNode.mjs` (which maps the same IR -> the `yoga-layout` npm
package) so on-device layout matches the Node test. Yoga symbols + `<yoga/*>`
headers come from `ReactAndroid::reactnative` (libreactnative.so) — no vendoring.
The render entry is `__RNW_WIDGET_RENDER(propsJson, optsJson)`; `nativeRender`
takes `widthDp/heightDp` (the widget cell) and builds `optsJson` for the pass.

## Actions (Phase 2)
`nativeInvokeAction(bundle, name, params)` reuses `bootRuntime()` (the shared
one-shot boot also used by `nativeRender`), then calls
`globalThis.__RNW_ACTIONS.invoke(name, paramsJson)` and returns the result
envelope JSON. A tap → `getBroadcast` PendingIntent (wired by WidgetRenderer) →
`BaseWidgetProvider.onReceive` → `HermesWidgetHost.invokeAction` → here. Verify
without a placed widget: `adb shell am broadcast -a com.appsent.widget.ACTION
-n <pkg>/.ExampleWidgetProvider --es rnw_action_name increment`.

## WidgetStorage (Phase 3)
`nativeRender` / `nativeInvokeAction` take a storage `byte[]` (the persisted JSON
blob) passed as the 3rd arg to `__RNW_WIDGET_RENDER(props, opts, storage)` /
`__RNW_ACTIONS.invoke(name, params, storage)`. The action result's `state` field
(if present) is the mutated storage; `BaseWidgetProvider` persists it via
`WidgetStorage` (DataStore) then re-renders. Verify the visible loop:
`pm clear <pkg>` then `am broadcast … --es rnw_action_name increment` *twice
sequentially* → a render then shows the count at 2.

## Two Hermes-specific gotchas (both fixed)
1. **esbuild CJS interop + Hermes:** esbuild's `__copyProps` re-exports CJS named
   bindings via `for (let key of ...) __defProp(to, key, {get:()=>from[key]})`.
   Hermes 0.14 doesn't give each for-of `let` iteration a fresh binding for the
   captured closure, so every getter returns the LAST export — `React.createElement`
   resolved to `version` ("19.1.0"). Fixed by a guarded post-build rewrite to
   `.forEach((key)=>...)` (a real per-call param) in `scripts/build-widget-bundle.mjs`.
2. **No `queueMicrotask`/timers in a bare runtime:** `withMicrotaskQueue(true)`
   powers Promises/`drainMicrotasks` but installs no global `queueMicrotask`, and
   there's no event loop. `installScheduling` backs `queueMicrotask` with
   `Promise.resolve().then` and defers `setTimeout` onto it (delay ignored — the
   commit is synchronous via `flushSyncWork`; deferred work runs on drain).
