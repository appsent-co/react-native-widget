# iOS widget host (proof of concept)

The iOS sibling of `android/`. Renders the **same** React widget — the byte-identical
`widget.bundle.js` the Android host evaluates — by booting a one-shot Hermes runtime,
laying the tree out with Yoga (via JSI), and drawing it with SwiftUI. Verified building
and running on the iOS 26.5 simulator (Xcode 26.5).

> **PoC scope:** correctness over footprint — every render/action boots and discards a
> fresh Hermes runtime (same one-shot model as Android; "don't worry about memory yet").
> Bytecode (`.hbc`) precompile, a real pod/SPM package, and tuned cell-size handling are
> deliberately deferred.

## The cross-platform contract (unchanged from Android)

The renderer is platform-independent: the JS bundle references no host API. The native
host only needs to provide three globals and call one entry, exactly as on Android:

- `globalThis.console` → host logging
- `globalThis.queueMicrotask` / `setTimeout` (one-shot scheduling)
- `globalThis.__RNW_YOGA_LAYOUT(ir) -> Frame[]` (the Yoga layout engine)
- then call `globalThis.__RNW_WIDGET_RENDER(propsJson, optsJson, storageJson) -> SerializedNode[] JSON`
  (render) or `globalThis.__RNW_ACTIONS.invoke(name, paramsJson, storageJson) -> envelope JSON`
  (a tap).

So `RNWidgetHermesHost.mm` is a near-verbatim port of
`android/src/main/cpp/HermesWidgetHost.cpp` — same Yoga IR → C-API mapping, same
scheduling shim, same error-card fallback.

## Layout

```
ios/
  vendor/                         self-contained, prebuilt deps (no RN/CocoaPods needed)
    hermes.xcframework            prebuilt iOS Hermes (RN 0.81.5 hermes-engine, all Apple slices)
    include/{hermes,jsi}/         ABI-matched Hermes + JSI headers
    yoga/yoga/                    vendored Yoga C++20 source (RN ReactCommon/yoga, ~19 .cpp, no folly)
  Sources/
    RNWidgetHost/                 ObjC++ Hermes host
      include/RNWidgetHermesHost.h   NSString-in / NSString-out facade for Swift
      RNWidgetHermesHost.mm          makeHermesRuntime + console(os_log) + scheduling +
                                     __RNW_YOGA_LAYOUT(Yoga C API), eval bundle, call entry
    RNWidget/                     Swift renderer + model + glue
      WidgetNode.swift               Codable mirror of SerializedNode (kind discriminator)
      JSONValue.swift                dynamic JSON for props
      Style.swift                    style reader (#RRGGBB[AA], fontSize, ...)
      WidgetTreeView.swift           SwiftUI renderer: ZStack(.topLeading) + per-node frame
                                     placement (= Android FrameLayout + left/top margins)
      RNWidgetStorage.swift          App-Group UserDefaults single-blob (= Android DataStore)
      RNWidgetRuntime.swift          Swift facade: load bundle resource → host → parse/persist
      RNWidgetActionIntent.swift     AppIntent: tap → invoke → persist → reloadTimelines
example/ios/
  project.yml                     xcodegen: app target + WidgetKit extension target
  App/                            iOS app (the on-simulator render proof)
  Widget/                         WidgetKit extension (TimelineProvider + Button(intent:))
  Resources/widget.bundle.js      the SAME bundle as Android (emitted by build-widget-bundle.mjs)
```

## How layout maps to SwiftUI

The JS-side Yoga pass (`src/layout`) computes an exact frame `{left,top,width,height}` for
every node, relative to its parent. The Swift renderer is therefore a single path (just like
the Kotlin one): each container is a `ZStack(alignment: .topLeading)` sized to its frame, and
every child is placed at its frame origin via `.offset(x:left, y:top)`. This is the SwiftUI
analogue of Android's "FrameLayout everywhere + `setViewLayoutMargin(LEFT/TOP)` +
`setViewLayoutWidth/Height`". Yoga already folded padding/margin/justify/align/gap into the
frames, so the renderer applies only position, size, and visual styles. Text leaves keep their
natural size (the analogue of Android's `wrap_content`) so a rough JS width estimate never clips.

## How Hermes + Yoga get into a widget extension

- **Hermes**: the prebuilt iOS `hermes.xcframework` from RN 0.81.5's `hermes-engine` pod —
  it has `ios-arm64` (device) + `ios-arm64_x86_64-simulator` slices and the same
  `facebook::hermes::makeHermesRuntime` API used on Android. Embedded (dynamic) in the host
  app; the extension finds it via `@executable_path/../../Frameworks`.
- **Yoga**: RN's `ReactCommon/yoga` C++ source is standalone C++20 (no folly), so it is
  vendored and compiled directly into each target. (watchOS's prebuilt xcframeworks are
  watchOS-sliced and ship no Yoga — they cannot be reused here.)
- **Headers**: `vendor/include` carries the Hermes + JSI headers that are ABI-matched to the
  prebuilt Hermes binary.

## Interaction / storage loop (RSC-like, mirrors Android)

A widget has no live JS at display time. Taps flow through serializable action descriptors,
not callbacks:

- **iOS 17+ widget**: `Button(intent: RNWidgetActionIntent(name, params))`. On tap, AppIntents
  runs `perform()` in the extension process → one-shot Hermes runs the `defineAction` handler
  (which mutates WidgetStorage) → the mutated `state` is persisted → `WidgetCenter.reloadAllTimelines()`
  → the next render reads the new value. (Sibling of the Android broadcast PendingIntent →
  `BaseWidgetProvider.onReceive` → Hermes → DataStore → reload path.)
- **In-app demo**: the same descriptor drives a plain SwiftUI `Button` that calls
  `RNWidgetRuntime.invoke` and re-renders — so the loop is exercised directly on the simulator.
- **Storage**: one JSON blob in an App Group's `UserDefaults` (JS owns the shape; native is
  schema-agnostic) — the iOS analogue of the single DataStore blob.

## Build & run

```bash
# 1. build the JS bundle (emits to both example/android and example/ios)
pnpm build:bundle

# 2. generate + build + run the iOS example
cd example/ios
xcodegen generate
xcodebuild -project WidgetExample.xcodeproj -scheme WidgetExampleApp \
  -sdk iphonesimulator -configuration Debug -arch arm64 \
  -derivedDataPath build/dd CODE_SIGNING_ALLOWED=NO build

xcrun simctl boot "iPhone 17"            # or any booted iOS 17+ sim
xcrun simctl install booted build/dd/Build/Products/Debug-iphonesimulator/WidgetExampleApp.app
xcrun simctl launch booted com.appsent.widgetexample
```

## What was verified

1. **Desktop harness** (macOS Hermes slice): the same `widget.bundle.js` →
   `RNWidgetHermesHost.render(...)` produces the correct `SerializedNode[]` with Yoga frames
   (row layout: `Count:` at x=0, the value at x=47), emoji intact; `invokeAction("increment",
   {amount:3})` over storage `{count:5}` returns `{ok:true,state:{count:8}}`.
2. **Simulator build**: the app + the WidgetKit extension compile and link Hermes + Yoga +
   the ObjC++ host + the SwiftUI renderer.
3. **On-device render**: the app renders the widget on the iPhone simulator — dark card,
   greeting with emoji, the flex row, the `+1` button — laid out by Yoga, drawn by SwiftUI.
4. **Storage → render**: seeding the App-Group blob to `{count:42}` and relaunching shows
   `Count: 42`, proving the persisted-state read path on-device. (Together with #1's
   invoke→persist, this is the full action loop — the in-app `+1` button uses the same
   `RNWidgetRuntime.invoke` path.)

## Hardening (from a 33-agent adversarial review)

- `__RNW_YOGA_LAYOUT` validates `root` / node-count bounds **before** `YGNodeCalculateLayout`
  (an empty or malformed IR could otherwise read out of bounds), and a `NodeBag` RAII guard
  frees every Yoga node exactly once on all exit paths (success, early return, or a JS
  exception) — fixing both an OOB read and a node leak.
- The WidgetKit extension now **embeds its own** `hermes.framework` (`embed: true`): a placed
  widget runs as its own process, so the simulator's "nested under the app's `PlugIns/`" rpath
  was a false pass — a real home-screen widget needs its own copy.
- The renderer sizes a node to its content when it has no Yoga frame, so a native error card
  (built without the engine) stays visible; a missing JS bundle now renders an error card; and
  `RNWidgetStorage` logs when the App Group container is unavailable (silent `.standard` fallback).
- **Android parity:** the same Yoga OOB/leak exists in `android/src/main/cpp/HermesWidgetHost.cpp`
  (`installYogaLayout`) — apply the identical guard + free-all-individually fix there.

## Known PoC limitations / next steps

- One-shot Hermes per render/action (no caching) — fine per the PoC's "ignore memory" remit.
- `Toggle` falls through to a plain box (same as Android); native `Toggle(isOn:intent:)` is a
  follow-up.
- Cell size is a fixed representative `systemMedium` (329×155); a real build should read the
  family/`GeometryReader` size and lay out per widget bounds.
- Ships JS *source*; a `.hbc` hermesc precompile is the cold-start optimization (off the
  critical path, same as Android).
- Packaging is a self-contained xcodegen example; a real distribution would be a podspec / SPM
  package + an Expo config plugin (the watchOS plugin/CLI is the template).
```
