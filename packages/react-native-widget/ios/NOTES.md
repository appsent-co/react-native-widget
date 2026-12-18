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
- **No white margins around the widget (iOS 17+/26):** WidgetKit insets widget content by a
  default ~16pt margin, so the `.containerBackground` showed through as a white border around
  the content. Fixed three ways: (1) `.contentMarginsDisabled()` on the `WidgetConfiguration`;
  (2) `RNWWidgetView` renders at the **actual** widget size via `GeometryReader` (not a hardcoded
  329×155), so the Yoga tree fills the real canvas; (3) `WidgetTreeView` fills the whole cell with
  the widget's own root background, and the `.containerBackground(for: .widget)` is set to that
  same color — so any uncovered area is the widget color, never white. (The in-app demo card had
  the same root cause — its root View sizes to content, shorter than the cell — fixed by the same
  cell-background fill.)

## Lean Hermes + bytecode (memory experiment, 2026-06-02)

The PoC originally shipped JS **source** and booted the **full** prebuilt Hermes (RN
0.81.5's `hermes.xcframework`), which compiles the bundle at render time. That compile is
the memory problem: parsing/compiling the 462 KB bundle spikes the widget extension's
`phys_footprint` ~12 MB **on every cold render**, and a placed widget peaked at **31.3 MB
— over the ~30 MB jetsam cap** that terminates the extension. Fixed by precompiling to
Hermes **bytecode** and running it on a **lean** Hermes VM (parser/compiler stripped).

### What changed

- **Bytecode, not source.** `hermesc -emit-binary -O` compiles `widget.bundle.js`
  (462 KB) → `widget.hbc` (237 KB). The lean VM cannot lazily compile, so this is an
  *eager* full compile (every function present). Shipped as the widget resource.
- **Lean Hermes VM.** Current Hermes (github.com/facebook/hermes `main`) has two VM
  targets — `hermesvm` (full) and **`hermesvmlean`** (the old `HERMES_BUILD_LEAN_LIBHERMES`
  flag is gone; lean is now a separate library that links `hermesHBCBackendLean` instead of
  the parser/AST/sema/IRGen/optimizer/HBC-generator). `makeHermesRuntime` + `evaluateJavaScript`
  on an `.hbc` buffer work unchanged; only source→bytecode compilation is removed. We patched
  `lib/CMakeLists.txt` to also package `hermesvmlean` as an Apple framework and built it for
  `iphonesimulator` (arm64, `MinSizeRel`, debugger+intl off). Vendored to
  `native/vendor/hermesvmlean.xcframework` (+ ABI-matched headers in `native/vendor/include-lean`).
- **mmap, not copy.** The host (`RNWidgetHermesHost.mm`) gained `renderWithBundlePath:` /
  `invokeActionWithBundlePath:`, which `mmap` the `.hbc` (read-only, file-backed = clean,
  demand-paged) via an `MmapBuffer : jsi::Buffer` instead of reading it into a `std::string`.
- **No source eval anywhere.** A lean VM rejects *any* source, including the host's inline
  `console` / `setTimeout` bootstraps — those are now installed through the **JSI API**
  (host functions + `Promise.resolve().then` for microtasks), not `evaluateJavaScript`.
- **Tiny GC heap.** Hermes' default GC `InitHeapSize` is **32 MB** (a dirty reservation that
  alone can blow the cap); the host now sets `withInitHeapSize(2 MB)` for the one-shot render.

### Results (iOS 26.5 simulator; `phys_footprint` via `task_info(TASK_VM_INFO)`)

| Binary (arm64, same build opts) | size | parser/compiler symbols |
| --- | --- | --- |
| vendored full (RN 0.81.5, **fat** x86_64+arm64) | 13.8 MB | present |
| from-source **full** `hermesvm` | 3.4 MB | present |
| from-source **lean** `hermesvmlean` | **2.2 MB** | **0** (parser/AST/sema/IRGen all gone) |

| WidgetExtension cold render | before-boot | after-eval | peak (after-render) |
| --- | --- | --- | --- |
| baseline (full + **source**) | 17.1 MB | 29.1 MB (**+12.0** compile spike) | **31.3 MB** (over cap) |
| **lean + bytecode** | 17.1 MB | 18.0 MB (**+0.9**) | **18.2 MB** |

Peak extension footprint **31.3 → 18.2 MB (~13 MB / 42%)**. The dominant win is *eliminating
the runtime parse/compile* (a dirty transient); the smaller binary mostly helps clean RSS.
**Caveat:** simulator numbers don't reflect a real device (sim binary is fat; macOS doesn't
enforce jetsam, so `os_proc_available_memory()` returns 0) — validate the absolute budget
on-device, but the *delta* and the removed compile spike are real.

### shermes → native binary (the other half of the experiment)

`shermes` is Static Hermes' **native** compiler (JS → C → machine code), *not* a bytecode
emitter (that's `hermesc -emit-binary`). It does compile our **untyped** React +
react-reconciler bundle: `shermes -O <bundle> -o widget_sh` (with `SDKROOT` set, linking
`libhermesvm` + `libshermes_console`) produces a working **arm64 Mach-O** that runs the
module. But for *this* widget it's the wrong tool for shrinking memory:

- The emitted C is **90 k lines / 3.4 MB**; the linked native executable is **1.3 MB** of
  compiled JS and it **still needs the 4.5 MB `libhermesvm` runtime** — vs **237 KB**
  bytecode + the **2.2 MB** lean VM.
- Untyped, dynamic JS can't be statically optimized — every op becomes native calls *into*
  the VM, so native code is far larger than bytecode with no speed/size benefit. Static
  Hermes pays off for **typed** Hermes code (`-typed`), which React is not.

**Conclusion: lean VM + `.hbc` is the right path here; shermes-native is not.** (Build steps
for both are reproducible from a `facebook/hermes` `main` checkout — see commit message / below.)

### Reproduce

```bash
# from a facebook/hermes main checkout ($HERMES):
cmake -S . -B build_host -G Ninja -DCMAKE_BUILD_TYPE=Release -DJSI_DIR=$PWD/API/jsi
cmake --build build_host --target hermesc shermes -j      # host compiler + shermes
build_host/bin/hermesc -emit-binary -O -out widget.hbc widget.bundle.js   # 462KB -> 237KB

# lean VM framework (after patching lib/CMakeLists.txt to package hermesvmlean as a framework):
cmake -S . -B build_iphonesimulator -G Ninja -DHERMES_APPLE_TARGET_PLATFORM=iphonesimulator \
  -DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_OSX_DEPLOYMENT_TARGET=17.0 \
  -DHERMES_ENABLE_DEBUGGER=false -DHERMES_ENABLE_INTL=false \
  -DHERMES_BUILD_APPLE_FRAMEWORK=true -DHERMES_BUILD_SHARED_JSI=false \
  -DIMPORT_HOST_COMPILERS=$PWD/build_host/ImportHostCompilers.cmake \
  -DJSI_DIR=$PWD/API/jsi -DCMAKE_BUILD_TYPE=MinSizeRel
cmake --build build_iphonesimulator --target hermesvmlean -j
xcodebuild -create-xcframework -framework build_iphonesimulator/lib/hermesvmlean.framework \
  -output hermesvmlean.xcframework

# shermes -> native (alternative, not used):
SDKROOT=$(xcrun --sdk macosx --show-sdk-path) build_host/bin/shermes -O widget.bundle.js -o widget_sh
```

## Known PoC limitations / next steps

- One-shot Hermes per render/action (no caching) — fine per the PoC's "ignore memory" remit.
- `Toggle` falls through to a plain box (same as Android); native `Toggle(isOn:intent:)` is a
  follow-up.
- The widget extension now lays out at the real widget size (`GeometryReader`); the in-app demo
  card still uses a fixed representative `systemMedium` (329×155), which is fine for a preview card.
- **iOS now ships `.hbc` bytecode on a lean VM** (see the memory experiment above). Remaining:
  build the **device** (`iphoneos` arm64) lean slice too (only the simulator slice is vendored),
  pair the `.hbc` build into `scripts/build-widget-bundle.mjs` (bytecode version must match the
  vendored lean VM — both come from the same hermes checkout), and apply the same lean+bytecode
  path to Android (its prefab Hermes is a different bytecode version, so it needs its own hermesc).
- Packaging is a self-contained xcodegen example; a real distribution would be a podspec / SPM
  package + an Expo config plugin (the watchOS plugin/CLI is the template).
```
