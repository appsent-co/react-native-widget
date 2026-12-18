# iOS widget host

The extension renders the same bundle as Android. See the
[widget protocol](../../../protocol/PROTOCOL.md) for the shared Hermes bridge,
render options, loader and action responses, layout and refresh policies.

## Where to start

- [RNWidgetRuntime](Sources/RNWidget/RNWidgetRuntime.swift) selects the bundle,
  prepares the render and handles cached snapshots.
- [RNWidgetHermesHost](Sources/RNWidgetHost/RNWidgetHermesHost.mm) supplies
  logging, memory limits, URLSession requests and platform options to the
  [shared dispatcher](../native/host-core/src/Dispatcher.cpp).
- [CoreTextMeasurer](Sources/RNWidgetHost/CoreTextMeasurer.mm) measures text
  during Yoga layout. [WidgetTreeView](Sources/RNWidget/WidgetTreeView.swift)
  draws the resulting frames. [WidgetImageDecoder](Sources/RNWidget/WidgetImageDecoder.swift)
  handles image validation and downsampling.

For current build steps, see the [workspace README](../../../README.md).
The following historical experiment records the original prototype's memory
measurements. Its paths, framework builds and results refer to that prototype.

## Lean Hermes + bytecode (memory experiment, 2026-06-02)

The PoC originally shipped JS **source** and booted the **full** prebuilt Hermes (RN
0.81.5's `hermes.xcframework`), which compiles the bundle at render time. That compile is
the memory problem: parsing/compiling the 462 KB bundle spikes the widget extension's
`phys_footprint` ~12 MB **on every cold render**, and a placed widget peaked at **31.3 MB
— over the ~30 MB jetsam cap** that terminates the extension. Fixed by precompiling to
Hermes **bytecode** and running it on a **lean** Hermes VM (parser/compiler stripped).

### What changed

- **Precompiled bytecode.** `hermesc -emit-binary -O` compiles `widget.bundle.js`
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
