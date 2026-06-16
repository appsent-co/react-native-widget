# `@appsent-co/react-native-widget` — Clean-Slate Rebuild Blueprint

## Monorepo strategy (decision first)

**pnpm workspace, multiple published artifacts, single git repo.** The current repo is `private:true`, `version 0.0.0`, one package whose `exports` point at raw `.ts`. That bundles three audiences (widget authors, app integrators, native build) into one entry and forces every consumer through the author's bundler. The rebuild splits along the **consumption boundaries that already exist in the code** (the JS layer never touches a host API beyond `__RNW_*`, and the native side is two independent toolchains):

- **`packages/`** holds the npm-published JS (one user-facing package `@appsent-co/react-native-widget` with subpath exports `.`, `/headless`, `/app`), plus internal workspace libs the bundle composes from.
- **`native/`** holds the **shared C++ `host-core/`** plus the two platform host shims and the iOS vendor binaries. iOS and Android both *compile the same `host-core/` sources* — this is the spine of the native rebuild and replaces the two drifted megafiles.
- **`protocol/`** is the **lightweight contract**: ONE human-readable `PROTOCOL.md` documenting the JSON shapes + the `__RNW_*` ABI, plus a `fixtures/` folder of shared golden JSON that every platform's existing test suite loads and asserts against. **No schema language, no codegen** — wire types are hand-written in each language (the normal, readable thing); the fixtures are the drift detector.
- **`tooling/`**, **`example/`**, and **`plugin/`** (Expo) round it out.

Workspace (not three repos) because the shared fixtures, the conformance suite, and the bundle build must run in one CI checkout — exactly the cross-cutting changes that silently drift today.

**File-status legend used throughout the tree:** `(was …)` = extracted/refactored from an existing file; **`NEW`** = greenfield (no current implementation on either side). Types are **hand-written per language** — nothing is generated.

---

## The full tree

```text
react-native-widget/                         # pnpm workspace root (git repo)
├── pnpm-workspace.yaml                       # packages: packages/*, native/host-core, native/ios, native/android, tooling/*, plugin, example/*
│                                             #   NOTE: native/vendor + protocol/ are NOT globbed (binaries / docs+data, not packages)
├── package.json                              # root: scripts orchestrate bundle→test→conformance across workspaces; packageManager pnpm
├── tsconfig.base.json                        # shared strict TS base (target ES2022, moduleResolution Bundler, NO DOM lib)
├── .gitattributes                            # native/vendor/**.xcframework → Git LFS (lean was untracked → unbuildable; now tracked)
├── .github/workflows/
│   ├── ci.yml                                # bundle, bundle-island lint, JS tests, conformance (fixtures), android assemble, ios xcodebuild
│   └── release.yml                           # publishes npm + pushes podspec/AAR on tag
│
│ ─────────────────────────────────────────────────────────────────────────────
│ LAYER 0 — THE PROTOCOL (a doc + shared fixtures; the contract, minus the machinery)
│ ─────────────────────────────────────────────────────────────────────────────
├── protocol/                                # NOT a workspace package — plain docs + test data
│   ├── PROTOCOL.md                           # the ONE human spec: every JSON shape + the BIDIRECTIONAL __RNW_* ABI (see "ABI directions"),
│   │                                         #   color grammar, frame-placement render algorithm, text-sizing rule, error-card fallback shape.
│   │                                         #   Replaces today's scattered JSDoc (the ABI lived only in a comment in headless.ts).
│   └── fixtures/                            # GOLDEN JSON — loaded IDENTICALLY by JS, Swift, Kotlin, C++ tests. Just data; no schema engine.
│       ├── nodes/*.json                       # SerializedNode[] inputs (nested view/text, frames, action descriptors)
│       ├── styles/*.json                      # style obj → expected YogaStyleIR (style-mapper conformance)
│       ├── colors.json                        # color string → expected RGBA (color-resolution conformance, all impls)
│       ├── yoga/*.json                        # YogaLayoutInput → expected Frame[] (the IR→engine parity oracle; was test/yogaExecutorNode coupling)
│       ├── text-measure.json                  # {text,fontSize} → expected {w,h} (text-intrinsic-size parity oracle)
│       ├── errorcard/*.json                   # error message → expected single-Text fallback tree (drives JS errorCard.ts AND C++ ErrorCard.cpp)
│       ├── abi/*.json                         # inbound/outbound ABI call+envelope round-trips (__RNW_log shape, YogaLayoutInput, FetchEnvelope)
│       └── envelopes/*.json                   # invoke/load/fetch envelope round-trips
│
│ ─────────────────────────────────────────────────────────────────────────────
│ LAYERS 1–4 — JS (published npm package + internal workspace libs)
│ ─────────────────────────────────────────────────────────────────────────────
├── packages/
│   ├── react-native-widget/                  # THE published package; subpath exports map to the libs below
│   │   ├── package.json                       # exports: "." → authoring, "./headless" → runtime+ABI, "./app" → widget center
│   │   ├── src/index.ts                       # '.' entry — re-export primitives + author APIs (was src/index.ts)
│   │   ├── src/headless.ts                    # './headless' entry — WIDGET island: installs __RNW_* ABI + polyfills, re-exports author subset (was src/headless.ts)
│   │   ├── src/app.ts                         # './app' entry — APP island: ReactWidgetCenter push API (refresh subsystem, NEW)
│   │   │                                      #   ⚠ COMPILATION-ISLAND RULE: ./app pulls widgetCenter.ts ONLY; never reachable from
│   │   │                                      #     headless.ts/index.ts. Enforced by bundle `external` + bundle-island lint (see tooling/bundle).
│   │   ├── src/widgetCenter.ts                # APP island client: setWidgetState/mergeWidgetState/getWidgetState/reloadWidget + isWidgetCenterAvailable
│   │   ├── src/NativeReactWidgetCenter.ts     # codegen TurboModule spec (TurboModuleRegistry-resolved, name "ReactWidgetCenter"); NEW
│   │   └── tsconfig.json
│   │
│   ├── authoring/                            # LAYER 1 — author-facing components + registries (WIDGET island)
│   │   ├── components/
│   │   │   ├── View.tsx · Text.tsx · Button.tsx · Link.tsx · Toggle.tsx   # (mirror src/components/*)
│   │   │   ├── Image.tsx                       # NEW primitive (inventory item)
│   │   │   ├── Timer.tsx                       # NEW self-ticking clock node (refresh subsystem axis)
│   │   │   └── createWidgetComponent.ts        # factory (was src/createWidgetComponent.ts)
│   │   ├── registry/
│   │   │   ├── registerWidget.ts               # widget+policy+loader registries (was src/registerWidget.ts, render orchestration moved out)
│   │   │   ├── renderRegisteredWidget.ts       # the __RNW_WIDGET_RENDER delegate (split OUT of registerWidget.ts)
│   │   │   ├── actions.ts                       # defineAction/invokeAction (was src/actions.ts)
│   │   │   ├── loader.ts                        # defineLoader/runLoader (was src/loader.ts)
│   │   │   └── storage.ts                       # WidgetStorage snapshot-in/data-out (was src/storage.ts)
│   │   └── errorCard.ts                         # ONE errorTree() builder; conformance-tested against protocol/fixtures/errorcard/* (mirrors C++ ErrorCard.cpp)
│   │
│   ├── reconciler/                           # LAYER 2 — renderer core (+ the hand-written WIRE TYPES, shared by the JS packages)
│   │   ├── types.ts                            # SerializedNode|Element|Text + Frame + Style + envelope TS types — hand-written (was src/types.ts)
│   │   ├── createHostConfig.ts                 # react-reconciler 0.32 host config (was src/createHostConfig.ts)
│   │   ├── render.ts                           # renderWidgetOnce one-shot sync commit+unmount (was src/render.ts)
│   │   ├── resolveStyle.ts                     # NEW — normalize styles for the renderer: color names/hex → rgba, unit coercion, BEFORE serialize.
│   │   │                                       #   Pushes resolution into JS (one place) so natives consume pre-resolved values (see "Resolve in JS").
│   │   └── serialize.ts                        # Instance tree → SerializedNode[] (was src/serialize.ts)
│   │
│   ├── layout/                               # LAYER 3 — JS layout binding (platform-neutral)
│   │   ├── index.ts                            # computeLayout driver: tree→Yoga IR→__RNW_YOGA_LAYOUT (inbound ABI)→attach frames (was src/layout/index.ts)
│   │   ├── style.ts                            # styleToYoga mapper (was src/layout/style.ts)
│   │   ├── yogaEnums.ts                        # numeric Yoga enum mirrors (was src/layout/yogaEnums.ts)
│   │   ├── types.ts                            # YogaStyleIR/YogaNodeIR/YogaLayoutInput (was src/layout/types.ts)
│   │   └── measureText.ts                      # JS text-intrinsic ORACLE (chars×fontSize×aspect); conformance-tested vs protocol/fixtures/text-measure.json
│   │
│   └── runtime/                              # LAYER 4 — headless host shim + ABI surface (WIDGET island; NEVER imports ./app)
│       ├── polyfills.ts                        # console/scheduling/timers/error routing (was src/runtime/polyfills.ts)
│       ├── setupConsole.ts                     # rich console over INBOUND __RNW_log(level,message); overrides native pre-eval console (was src/runtime/setupConsole.ts)
│       ├── fetch.ts                            # WHATWG-fetch subset over INBOUND __RNW_FETCH(url,optsJson)→Promise<FetchEnvelope> (was src/runtime/fetch.ts)
│       ├── abi.ts                              # installs the 4 OUTBOUND __RNW_* globals — the ONE wiring file (extracted from headless.ts)
│       ├── jsonSafe.ts                         # ONE safe parseObject/parseValue util (kills the 4 duplicated copies)
│       └── (widgetCenter.ts lives in packages/react-native-widget/src/ — see "./app entry" below)   # APP island ONLY client; never in runtime/
│
│ ─────────────────────────────────────────────────────────────────────────────
│ LAYER 5 — SHARED NATIVE C++ HOST CORE  (the split of the 931-line .cpp / 1114-line .mm)
│            ONE physical dir compiled by BOTH iOS (SPM/podspec) AND Android (CMake)
│ ─────────────────────────────────────────────────────────────────────────────
├── native/
│   ├── host-core/                            # platform-NEUTRAL C++ (depends only on jsi + Yoga C API + Hermes RuntimeConfig)
│   │   ├── include/rnw/                       # public headers the platform shims include
│   │   │   ├── PlatformFetch.h                 # interface: start(reqId,url,optsJson,Mailbox*) + cancelAll() — the clean seam
│   │   │   ├── Logger.h                        # interface: log(level,message) — backs INBOUND __RNW_log (console/pump sink)
│   │   │   ├── BufferProvider.h               # interface: jsi::Buffer source (mmap .hbc vs source vs byte[])
│   │   │   ├── HeapConfig.h                    # struct: initHeapMB/maxHeapMB (iOS sets, Android defaults)
│   │   │   ├── RuntimeGate.h                   # optional RAII concurrency gate (iOS semaphore(1); Android no-op)
│   │   │   └── Host.h                          # ALL FOUR cores: renderCore/invokeCore/loadAndRenderCore/policyCore (one core per outbound ABI entry)
│   │   ├── engine/
│   │   │   ├── BootRuntime.cpp                 # makeHermesRuntime + RuntimeConfig(HeapConfig) + install globals + eval + drain (unified bootRuntime)
│   │   │   ├── RenderCore.cpp                  # renderCore — calls OUTBOUND __RNW_WIDGET_RENDER (was inlined in Android nativeRender; factored on iOS)
│   │   │   ├── InvokeCore.cpp                  # invokeCore — calls OUTBOUND __RNW_ACTIONS.invoke (was inlined in Android nativeInvokeAction)
│   │   │   ├── LoadAndRenderCore.cpp           # loadAndRenderCore — calls OUTBOUND __RNW_LOAD: token-register / mailbox-lifecycle / then-plumbing / pump / render
│   │   │   └── PolicyCore.cpp                  # ⭐ NEW — policyCore reads OUTBOUND __RNW_WIDGET_POLICY → RefreshPolicy (greenfield on BOTH platforms; see "Net-new" note)
│   │   ├── globals/                           # host-fn installers (registry of "install one INBOUND global"; native JSI host-fn path, NOT source-eval)
│   │   │   ├── InstallConsole.cpp             # INBOUND __RNW_log(level,message) → Logger; REPLACES Android source-eval console strings (see "Console unification")
│   │   │   ├── InstallScheduling.cpp          # INBOUND queueMicrotask/setTimeout/clearTimeout/setInterval JSI host fns; REPLACES Android source-eval timers
│   │   │   ├── InstallYoga.cpp                # INBOUND __RNW_YOGA_LAYOUT(YogaLayoutInput)→Frame[] host fn (calls yoga/ below)
│   │   │   └── InstallFetch.cpp               # INBOUND __RNW_FETCH(url,optsJson)→Promise<FetchEnvelope>: budget/concurrency/teardown guards + executor capture + PlatformFetch.start
│   │   ├── yoga/                              # the de-duplicated Yoga engine (was copy-pasted in BOTH megafiles, already drifted)
│   │   │   ├── YogaLayout.cpp                  # IR→Yoga-C-API: applyYogaStyle/applyLen/applyEdges/kEdges/availableSize → Frame[]
│   │   │   └── NodeBag.h                       # RAII free-all-on-every-path + root/n bounds validation (the HARDENED iOS version, now canonical)
│   │   ├── fetch/                             # async pump (was Job/Mailbox/Pending/LoadState dup'd across platforms)
│   │   │   ├── Mailbox.h                       # Mailbox/Job/Pending/LoadState data model
│   │   │   ├── Pump.cpp                        # settlePass + pumpLoad (bounded-wait, GC-safepoint slices, lost-wakeup-safe)
│   │   │   ├── ExtractLoadData.cpp            # JSON.parse {ok,data} via runtime's own JSON
│   │   │   └── TokenTable.cpp                  # token→weak_ptr<Mailbox> routing (Android token path; iOS may direct-capture)
│   │   ├── serialize/
│   │   │   ├── JsonEscape.cpp                  # jsonEscape (was byte-identical dup)
│   │   │   └── ErrorCard.cpp                   # errorJson single-Text fallback; conformance-tested vs protocol/fixtures/errorcard/* (one golden w/ JS errorCard.ts)
│   │   └── CMakeLists.txt                      # builds a static/object lib `rnw_host_core` — included by BOTH platform builds below
│   │
│   ├── ios/                                   # iOS platform shim (ObjC++/Swift) — the per-platform half of the old .mm
│   │   ├── RNWidgetHost/                       # ObjC++ shim implementing host-core interfaces
│   │   │   ├── include/RNWidgetHermesHost.h    # ObjC facade: render/invoke/loadAndRender/readPolicy class methods (was the .h; readPolicy NEW)
│   │   │   ├── RNWidgetHermesHost.mm           # THIN: marshaling + calls into host-core cores incl. policyCore (was 1114 lines → ~150)
│   │   │   ├── NSURLSessionFetch.mm            # PlatformFetch impl: ephemeral session + dataTask + buildFetchEnvelope (256KB/json-text gate per PROTOCOL.md)
│   │   │   ├── OsLogLogger.mm                  # Logger impl: os_log + NSLog (backs INBOUND __RNW_log)
│   │   │   ├── MmapBuffer.mm                   # BufferProvider impl: mmap(.hbc) / StringBuffer(source)
│   │   │   ├── HeapConfig.mm                   # iOS HeapConfig (2MB init / 24–64MB max for jetsam cap)
│   │   │   ├── RuntimeSemaphore.mm             # RuntimeGate impl: dispatch_semaphore(1) live-runtime cap
│   │   │   ├── MemoryInstrumentation.mm        # rnwPhysFootprintMB/rnwLogMem (iOS-only diagnostic)
│   │   │   └── NSStringMarshal.h               # toNS/toStd UTF-8 (CESU-8-safe) — renamed from StringMarshal.h; NOT shared w/ Android (NSString-specific)
│   │   ├── RNWidget/                           # LAYER 6+7 iOS — SwiftUI renderer + WidgetKit integration (library, NOT example)
│   │   │   ├── WidgetNode.swift                 # Codable wire model — hand-written, kept in sync via fixtures (was WidgetNode.swift)
│   │   │   ├── JSONValue.swift                  # dynamic-JSON accessor for props (was Style/JSONValue.swift)
│   │   │   ├── Style.swift                      # reads PRE-RESOLVED styles (rgba already resolved in JS — no color parser here; see "Resolve in JS")
│   │   │   ├── WidgetTreeView.swift            # SwiftUI ZStack/offset frame-placed renderer + borderRadius + interaction; text sizes to content per PROTOCOL.md
│   │   │   ├── RNWInteraction.swift            # Button(intent:)/Link strategy injection
│   │   │   ├── RNWidgetStorage.swift           # App-Group UserDefaults blob (was RNWidgetStorage.swift)
│   │   │   ├── RNWidgetRuntime.swift           # Swift facade over the host (was RNWidgetRuntime.swift)
│   │   │   ├── RNWidgetActionIntent.swift       # AppIntent → invoke → reloadAllTimelines (was RNWidgetActionIntent.swift)
│   │   │   ├── RNWTimelineProvider.swift        # NEW LIBRARY TimelineProvider base (MOVED from example/RNWWidget.swift; now calls readPolicy → RefreshPolicy)
│   │   │   ├── ReactWidgetCenterModule.swift    # NEW iOS app-push counterpart to Android ReactWidgetCenterModule.kt (refresh subsystem; greenfield)
│   │   │   ├── RNWWidgetBundle.swift            # WidgetBundle scaffold consumers subclass
│   │   │   └── RefreshPolicy+Timeline.swift     # NEW — RefreshPolicy → TimelineReloadPolicy mapping (refresh subsystem, iOS half; greenfield)
│   │   ├── RNWidget.podspec                     # ← references ../host-core (source_files include host-core/**) + RNWidgetHost + RNWidget; vendors ../vendor
│   │   └── Package.swift                        # SPM: target rnw_host_core (path ../host-core), targets RNWidgetHost, RNWidget; vendors ../vendor hermes/yoga
│   │
│   ├── android/                               # Android platform shim — the per-platform half of the old .cpp + Kotlin
│   │   ├── build.gradle                        # :widget lib; prefab hermes-engine/ReactAndroid; maven-publish block (NEW: AAR publishable)
│   │   ├── src/main/cpp/
│   │   │   ├── CMakeLists.txt                   # add_subdirectory(../../../host-core) ; target_link rnw_host_core + hermesvm/jsi/reactnative
│   │   │   ├── HermesWidgetHost.cpp             # THIN JNI: 5 entry points (render/invoke/loadAndRender/readPolicy + fetchComplete) + byte[]↔string marshal (was 931 lines → ~200)
│   │   │   ├── OkHttpFetchBridge.cpp            # PlatformFetch impl: ensureFetcher/platformFetchStart/cancelAll JNI up-calls + nativeFetchComplete routing
│   │   │   ├── AndroidLogger.cpp                # Logger impl: __android_log_print (backs INBOUND __RNW_log)
│   │   │   └── JByteArrayMarshal.h              # toStdString/toByteArray (byte[], emoji-safe) — renamed from StringMarshal.h; NOT shared w/ iOS (jbyteArray-specific)
│   │   └── src/main/
│   │       ├── java/com/appsent/widget/
│   │       │   ├── HermesWidgetHost.kt           # JNI facade (was HermesWidgetHost.kt); DEFAULT_DEADLINE_MS aligned to the shared value (see host-core doc §6)
│   │       │   ├── WidgetHost.kt                 # host seam interface + AssetWidgetHost test impl (was WidgetHost.kt)
│   │       │   ├── RnwFetcher.kt                 # OkHttp transport; envelope built to the shared FetchEnvelope field set (was RnwFetcher.kt)
│   │       │   ├── WidgetNode.kt                 # kotlinx-serialization wire model — hand-written, kept in sync via fixtures (was model/WidgetNode.kt)
│   │       │   ├── Style.kt                      # reads PRE-RESOLVED styles (rgba already resolved in JS — no color parser here; see "Resolve in JS") (was Style.kt)
│   │       │   ├── WidgetRenderer.kt             # RemoteViews frame-placed renderer + borderRadius (parity fix); text sizes to content per PROTOCOL.md (was WidgetRenderer.kt)
│   │       │   ├── WidgetStorage.kt              # DataStore blob (was WidgetStorage.kt)
│   │       │   ├── WidgetActions.kt              # broadcast contract constants (was WidgetActions.kt)
│   │       │   ├── BaseWidgetProvider.kt         # AppWidgetProvider lifecycle + action loop; now calls readPolicy → RefreshPolicy (was BaseWidgetProvider.kt)
│   │       │   ├── RefreshScheduler.kt           # NEW — RefreshPolicy → WorkManager mapping (refresh subsystem, Android half; greenfield)
│   │       │   └── ReactWidgetCenterModule.kt    # NEW — TurboModule app-push sink (refresh subsystem; greenfield)
│   │       └── res/layout/
│   │           ├── rnw_root.xml · rnw_box.xml · rnw_text.xml   # the ACTUAL palette (rnw_row.xml / rnw_column.xml DELETED — dead)
│   │
│   └── vendor/                                # iOS-ONLY vendored binaries — NOT a workspace package (excluded from pnpm-workspace globs)
│       ├── hermes.xcframework/ · hermesvmlean.xcframework/   # full + lean, BINARIES via Git LFS (lean was untracked → unbuildable; now committed)
│       ├── include/ · include-lean/           # ABI-matched headers
│       └── yoga/                              # Yoga C++ source compiled into iOS targets (Android reuses libreactnative; does NOT vendor)
│                                              #   Fetch/refresh of these binaries is automated by tooling/vendor/ (scripts only live there)
│
│ ─────────────────────────────────────────────────────────────────────────────
│ LAYER 9 — BUILD & TOOLING
│ ─────────────────────────────────────────────────────────────────────────────
├── tooling/
│   ├── bundle/
│   │   ├── build-widget-bundle.mjs            # esbuild IIFE; entry example/widget/index.tsx; bundleOptions() marks './app' EXTERNAL (island guard);
│   │   │                                      #   async-await:false lowering is an INLINE bundleOptions flag (supported:{'async-await':false}); exports for tests
│   │   └── patchHermesInterop.mjs             # the guarded __copyProps for-of/let rewrite, ISOLATED + unit-tested (genuinely brittle)
│   ├── hbc/
│   │   ├── compile-hbc.mjs                     # AUTOMATES hermesc -emit-binary -O; pins bytecode version per platform (was manual, prose-only)
│   │   └── hermes-version.json                 # single source pinning Hermes/bytecode versions (Android 0.14.1 / iOS lean / source)
│   └── vendor/                                # SCRIPTS ONLY — no binaries here (binaries live under native/vendor/)
│       ├── fetch-hermes-xcframework.mjs        # downloads/refreshes native/vendor/{hermes,hermesvmlean}.xcframework (LFS pointer or direct)
│       └── README.md                           # vendoring layout doc (was ios/NOTES.md content, made actionable)
│
│ ─────────────────────────────────────────────────────────────────────────────
│ PACKAGING (Expo plugin) + EXAMPLE + TESTS
│ ─────────────────────────────────────────────────────────────────────────────
├── plugin/                                   # Expo config plugin (was absent; watchOS plugin is the template)
│   ├── app.plugin.js                          # entry
│   └── src/withWidget.ts                      # wires WidgetExtension target, App Group, AppWidgetProvider, bundle resource
│
├── example/
│   ├── widget/                                # the JS widget app (consumer of the bundle) — imports ONLY '.'/'./headless', NEVER './app'
│   │   ├── index.tsx · SampleWidget.tsx · WeatherWidget.tsx   # (mirror example/widget/*)
│   ├── app/                                   # (optional) the host RN app that drives push refresh — the ONLY place './app' is imported
│   ├── android/                               # consumes native/android via project(':widget') (mirror example/android)
│   └── ios/                                   # xcodegen project.yml consuming native/ios pod/SPM (mirror example/ios)
│       └── Resources/widget.bundle.js + widget.hbc   # build outputs (regenerated, not hand-committed)
│
└── tests/                                    # LAYER 10
    ├── js/
    │   ├── smoke.test.tsx                      # reconciler via renderWidgetOnce on TS source (was test/smoke.test.tsx)
    │   ├── headless.test.mjs                   # bundle in bare Hermes-like vm (was test/headless.test.mjs)
    │   ├── loader.test.mjs                     # load→fetch→data→render with mocked __RNW_FETCH (was test/loader.test.mjs)
    │   ├── bundle-island.test.mjs             # NEW — greps built widget.bundle.js for ReactWidgetCenter/widgetCenter symbols; FAILS if ./app leaked in
    │   └── yogaExecutorNode.mjs               # __RNW_YOGA_LAYOUT via yoga-layout npm (was test/yogaExecutorNode.mjs)
    ├── conformance/                           # THE CONFORMANCE SUITE — loads protocol/fixtures/* and asserts; the drift detector
    │   ├── color.conformance.mjs              # JS color resolution vs colors.json
    │   ├── style.conformance.mjs              # styleToYoga vs styles/*.json
    │   ├── yoga-parity.conformance.mjs        # JS executor vs yoga/*.json (the oracle the native ports must match)
    │   ├── text-measure.conformance.mjs       # JS measureText vs text-measure.json
    │   ├── errorcard.conformance.mjs          # JS errorCard.ts vs errorcard/*.json
    │   ├── abi.conformance.mjs                # inbound/outbound ABI call+envelope shapes vs abi/*.json (__RNW_log/YogaLayoutInput/FetchEnvelope)
    │   ├── host_core_yoga_test.cpp            # C++ YogaLayout vs yoga/*.json (native side of the parity oracle)
    │   └── host_core_abi_test.cpp            # C++ InstallConsole/InstallFetch shapes vs abi/*.json (verifies console unification + envelope field set)
    │       # (the native harnesses below ALSO load the SAME fixtures for decode parity — no separate codegen test needed)
    └── native/
        ├── ios/RNWidgetHostTests.swift        # off-main render/invoke/loadAndRender/readPolicy harness; decodes protocol/fixtures/nodes/*
        └── android/WidgetTreeTest.kt          # decode + render harness; decodes protocol/fixtures/nodes/* (was android/src/test/.../WidgetTreeTest.kt)
```

---

## Layer 0 — `protocol/` is the contract, minus the machinery

The current code defines the node model in **three** places (`src/types.ts`, `WidgetNode.kt`, `WidgetNode.swift`), color parsing **divergently twice**, the fetch-envelope field set in **two** places, and the ABI only as JSDoc in `headless.ts`. The rebuild keeps types **hand-written in each language** — the normal, readable thing every developer expects — and stops drift with two cheap artifacts instead of a codegen pipeline:

1. **`PROTOCOL.md`** — one human-readable document of every JSON shape and the full `__RNW_*` ABI (the thing that today lives only in a comment). It's the spec a developer reads before touching either side.
2. **`protocol/fixtures/*.json`** — shared golden test data (`{input → expected output}`). Every platform's *existing* test suite loads the same files and asserts. It's just data — no schema language, no generators, no build step — so a developer reads `colors.json` and instantly knows what's expected. CI fails the moment Swift, Kotlin, C++, or JS disagree on the wire format.

Why this is enough: **the native side is already a near-dumb painter.** `layout/index.ts` computes Yoga frames in JS and attaches `node.layout` to each serialized node *before* it crosses to native, so the renderers just place by absolute frame. The remaining shared surface is small — a handful of node kinds, a dozen style fields, color, and three envelopes — and "small surface, verified by fixtures" is the right-sized tool for it. The full schema-codegen approach is what you reach for at ≥3 platforms or a published stable API; revisit it then.

### Resolve in JS — delete a class of drift at the source

Beyond *detecting* drift with fixtures, the rebuild *prevents* a whole class of it by resolving more in JS (where there's one implementation), so the natives never re-derive it:

- **Colors** (`reconciler/resolveStyle.ts`) — names/hex/shorthands are resolved to a single `rgba` form in JS before serialization. `Style.swift` / `Style.kt` then just read numeric `rgba` and have **no color parser**, so "orange renders on Android but not iOS" becomes structurally impossible — not merely fixture-tested.
- **Layout** — already resolved in JS today (frames attached in `layout/index.ts`); the rebuild keeps that.

`colors.json` still exists to pin the *one* JS resolver, but there's no second/third parser to keep it honest against.

### ABI directions — documented in `PROTOCOL.md`, verified by fixtures

The ABI is **bidirectional**: the JS depends on host-installed globals just as much as the host depends on JS-installed ones. `PROTOCOL.md` documents **both directions**, and `protocol/fixtures/abi/*.json` makes both conformance-tested (`abi.conformance.mjs` on the JS side, `host_core_abi_test.cpp` on the native side):

**OUTBOUND (host → JS; what the native cores CALL):**

| Global | Signature | Native caller | JS provider |
|---|---|---|---|
| `__RNW_WIDGET_RENDER` | `(SerializedNode root, RenderOpts) → SerializedNode[]` | `RenderCore.cpp` | `renderRegisteredWidget.ts` |
| `__RNW_ACTIONS.invoke` | `(ActionDescriptor, state) → InvokeResult` | `InvokeCore.cpp` | `actions.ts` |
| `__RNW_LOAD` | `(LoaderContext) → Promise<LoadResult>` | `LoadAndRenderCore.cpp` | `loader.ts` |
| `__RNW_WIDGET_POLICY` | `(widgetId) → RefreshPolicy` | `PolicyCore.cpp` | `registerWidget.ts` |

**INBOUND (JS → host; what the native installers PROVIDE and the JS shims CONSUME):**

| Global | Signature | Native installer | JS consumer |
|---|---|---|---|
| `__RNW_YOGA_LAYOUT` | `(YogaLayoutInput) → Frame[]` | `globals/InstallYoga.cpp` | `layout/index.ts` |
| `__RNW_FETCH` | `(url, optsJson) → Promise<string>` (`FetchEnvelope` JSON) | `globals/InstallFetch.cpp` | `runtime/fetch.ts` |
| `__RNW_log` | `(level, message) → void` | `globals/InstallConsole.cpp` | `runtime/setupConsole.ts` |
| `queueMicrotask` / `setTimeout` / `clearTimeout` / `setInterval` | scheduling primitives | `globals/InstallScheduling.cpp` | `runtime/polyfills.ts` |

The previously-missing piece was naming `__RNW_YOGA_LAYOUT` / `__RNW_FETCH` / `__RNW_log` (and the scheduling primitives) as part of the contract, not just the four outbound ones. Listing only the outbound four left the actual JS↔native seam — the layout/fetch/console payload shapes — free to drift; the `abi/*.json` fixtures close that.

---

## Layer 5 — `native/host-core/` compiled by BOTH sides (explicit path)

This is the headline of the rebuild: the ~byte-identical Yoga engine, JSON helpers, async pump, and the orchestration cores stop being copy-pasted between the 931-line `.cpp` and 1114-line `.mm`. They live once in `native/host-core/` and are pulled into each platform build:

- **Android**: `native/android/src/main/cpp/CMakeLists.txt` does `add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../../../host-core)` and links the resulting `rnw_host_core` object lib alongside `hermes-engine::hermesvm` / `ReactAndroid::jsi` / `ReactAndroid::reactnative`. `HermesWidgetHost.cpp` shrinks to the JNI entry points + marshaling.
- **iOS**: `native/ios/RNWidget.podspec` (`source_files` glob includes `../host-core/**/*.{cpp,h}`) **and** `native/ios/Package.swift` (an `rnw_host_core` target with `path: "../host-core"`) compile the identical sources. `RNWidgetHermesHost.mm` shrinks to ObjC facade + marshaling.

Everything the core needs from the platform is an **injected interface** (`PlatformFetch`, `Logger`, `BufferProvider`, `HeapConfig`, `RuntimeGate`). The iOS impls (`NSURLSessionFetch.mm`, `OsLogLogger.mm`, `MmapBuffer.mm`, `RuntimeSemaphore.mm`) and Android impls (`OkHttpFetchBridge.cpp` + `RnwFetcher.kt`, `AndroidLogger.cpp`) sit *below* the seam. The drifted Yoga teardown is resolved by adopting the hardened `NodeBag.h` (RAII + bounds-check) as the single canonical version. (Full interface in `docs/rebuild/02-host-core-interface.md`.)

### Four cores for four outbound entries — `policyCore` closes the spine

`Host.h` declares **one core per outbound ABI entry**: `renderCore`, `invokeCore`, `loadAndRenderCore`, and **`policyCore`** (`engine/PolicyCore.cpp`). Today there are only three — `__RNW_WIDGET_POLICY` has no native reader on *either* platform, so without a shared `policyCore` the refresh-policy read would be re-implemented twice and drift the moment both platforms wire it. The single `policyCore` is the only place that reads `__RNW_WIDGET_POLICY` and decodes `RefreshPolicy`; both `RNWidgetHermesHost.mm` (`readPolicy`) and `HermesWidgetHost.cpp` (`readPolicy` JNI entry) call it.

### Console & scheduling unification — a behavioral migration, not a mechanical move

Today the two platforms diverge in *how* the console and timers are installed: **Android source-EVALs** them as JS strings (`HermesWidgetHost.cpp` installs `console`/`setTimeout` via `evaluateJavaScript`), while **iOS installs them as native JSI host functions** (`.mm`). `globals/InstallConsole.cpp` and `globals/InstallScheduling.cpp` **REPLACE Android's source-eval strings** with the iOS-style native host functions — a behavioral unification with a real ordering contract:

1. **Pre-eval:** `BootRuntime.cpp` installs the *native* one-arg `__RNW_log`-backed console and the scheduling host fns **before** evaluating the bundle, so any logging during early module init is captured.
2. **Post-eval:** the bundle's own rich `runtime/setupConsole.ts` then **overrides** `console.*` with the formatting-aware shim that routes through the same inbound `__RNW_log(level,message)`.

`protocol/fixtures/abi/*` includes a `__RNW_log` call-shape fixture so this is **verified, not assumed**: `host_core_abi_test.cpp` asserts the native installers emit the contract `(level,message)` shape, and `abi.conformance.mjs` asserts `setupConsole.ts` calls it identically.

---

## Layers 1–4 — JS package shape & compilation islands

`packages/react-native-widget` is the only published name, with subpath exports matching the existing split plus a new one:
- `.` → `authoring/` (View/Text/Button/Link/Toggle/**Image/Timer**, `registerWidget`, `defineAction`, `defineLoader`, storage hooks).
- `./headless` → `runtime/abi.ts` installs the four `__RNW_*` outbound globals (extracted from today's `headless.ts`, which was the only file that knew the full outbound ABI).
- `./app` → `src/widgetCenter.ts` (the ReactWidgetCenter client — new refresh entry; resolves the `NativeReactWidgetCenter.ts` codegen TurboModule spec via `TurboModuleRegistry`).

Hand-written TS wire types live in `reconciler/types.ts` (was `src/types.ts`) and are re-exported — no generated `contract-types` package.

### The `./app` exclusion is STRUCTURAL, not documentary

The bundle entry is `example/widget/index.tsx`, which transitively pulls whatever a widget component imports. Nothing intrinsic stops a widget author from importing `@appsent-co/react-native-widget/app` into a component, which would drag the **app-only `ReactWidgetCenter` TurboModule client** into `widget.bundle.js` / `widget.hbc` — bloating the ~30MB iOS extension and referencing a TurboModule that is not registered in the extension process. The rebuild enforces this three structural ways:

1. **Bundle-external:** `tooling/bundle/build-widget-bundle.mjs` `bundleOptions()` sets `external: ['@appsent-co/react-native-widget/app']`, so the widget center can **never** enter the bundle even if imported.
2. **Conformance lint:** `tests/js/bundle-island.test.mjs` greps the *built* `widget.bundle.js` for `ReactWidgetCenter`/`widgetCenter` symbols and **fails CI** if any leaked in.
3. **Compilation islands:** `src/widgetCenter.ts` (+ `src/NativeReactWidgetCenter.ts` spec + `src/app.ts`) form the **APP island**; `runtime/abi.ts` / `runtime/polyfills.ts` / `src/headless.ts` form the **WIDGET island**. The two must never cross-import. The island boundary is documented at both files and enforced by (1) and (2).

Other cleanups baked into the structure: `renderRegisteredWidget` is split out of `registerWidget.ts`; `errorCard.ts` is the single error-tree builder, **driven by `protocol/fixtures/errorcard/*`** and conformance-tested against the same golden as C++ `ErrorCard.cpp`; `jsonSafe.ts` replaces the four duplicated JSON-parse helpers.

### Text measurement is a fixture oracle, not a JS-only guess

`layout/measureText.ts` (today a deliberate `chars × fontSize × GLYPH_ASPECT` approximation with no real font metrics) is text intrinsic sizing's **single oracle**. Because JS-estimate vs SwiftUI text-autosizing vs RemoteViews `TextView` is a real cross-platform parity hazard, the rebuild adds `protocol/fixtures/text-measure.json` (`{text,fontSize} → {w,h}`). `measureText.ts` is conformance-tested against that fixture (`text-measure.conformance.mjs`), and `PROTOCOL.md` states the rule that native renderers (`WidgetTreeView.swift`, `WidgetRenderer.kt`) **must size text to content consistently with the JS estimate**.

---

## Layers 6–8 — per-platform adapters, integration, refresh

UI emitters stay platform-specific and physically separate from shared code: `WidgetTreeView.swift` (SwiftUI ZStack/offset) vs `WidgetRenderer.kt` (RemoteViews). Two **drift fixes are structural**: (1) Android gains `borderRadius` parity in `WidgetRenderer.kt`; (2) the iOS `TimelineProvider` moves **from the example into the library** (`native/ios/RNWidget/RNWTimelineProvider.swift`) so iOS finally ships a provider like Android's `BaseWidgetProvider`.

### The refresh subsystem is greenfield on BOTH native sides — tagged NEW, not "extracted"

A migrator reading the tree must not mistake the refresh files for refactors of existing code. The **entire policy-read + scheduler wiring is net-new on both platforms** — neither the `.mm` nor the `.cpp` has any method that invokes `__RNW_WIDGET_POLICY` today. The following are **all greenfield**:

| New file / entry point | Platform | Role |
|---|---|---|
| `engine/PolicyCore.cpp` + `policyCore` in `Host.h` | shared C++ | the single native reader of `__RNW_WIDGET_POLICY` |
| `readPolicy` (`RNWidgetHermesHost.mm` / `RNWidgetHermesHost.h`) | iOS | facade that invokes `policyCore` |
| `readPolicy` JNI entry (`HermesWidgetHost.cpp` / `HermesWidgetHost.kt`) | Android | facade that invokes `policyCore` |
| `RefreshPolicy+Timeline.swift` | iOS | `RefreshPolicy` → `TimelineReloadPolicy` |
| `RNWTimelineProvider.swift` | iOS | library provider that reads policy + builds timeline |
| `ReactWidgetCenterModule.swift` | iOS | app-push sink (counterpart to the Kotlin module) |
| `RefreshScheduler.kt` | Android | `RefreshPolicy` → WorkManager |
| `ReactWidgetCenterModule.kt` | Android | TurboModule app-push sink |
| `src/widgetCenter.ts` + `src/NativeReactWidgetCenter.ts` (codegen spec) + `src/app.ts` + `Timer.tsx` | JS | widget-center client, TurboModule spec, `./app` entry, self-ticking node |

The loader deadline (today 20000 Android vs 8000 iOS) is aligned to one value documented in `PROTOCOL.md` and consumed by both callers.

---

## Layers 9–10 — build, packaging, tests

`tooling/bundle/` keeps the esbuild pipeline but isolates the genuinely brittle bit — `patchHermesInterop.mjs` (the guarded `__copyProps` for-of/let rewrite) — into its own unit-tested module. The `async-await:false` down-lowering is **not** its own module: it is a single esbuild flag (`supported: {'async-await': false}`) that stays inline in `bundleOptions()`. `tooling/hbc/compile-hbc.mjs` **automates** the `.hbc` step that is manual/prose-only today, pinned by `hermes-version.json`.

Packaging gaps are filled: `RNWidget.podspec` + `Package.swift` (iOS), `maven-publish` in `native/android/build.gradle` (AAR), and a `plugin/` Expo config plugin.

### Single vendor story — binaries under `native/vendor/`, scripts under `tooling/vendor/`

There is exactly **one** vendor root for binaries. Previously the lean xcframework lived untracked at `ios/vendor-lean/` (so a clean checkout was unbuildable) and the full one at `ios/vendor/`; Phase 3c merged them into **`native/vendor/`** (`hermes.xcframework` + `hermesvmlean.xcframework`, `include` + `include-lean`, `yoga`) as the single binaries location, tracked via **Git LFS** (`.gitattributes` globs `native/vendor/**.xcframework`). The **`tooling/vendor/`** dir holds **scripts only**; it never holds binaries.

- `native/vendor/` is iOS-only (Android reuses `libreactnative` and vendors nothing).
- `pnpm-workspace.yaml` globs `native/host-core`, `native/ios`, `native/android` **explicitly** — it does **not** glob `native/*`, so `native/vendor` (and `protocol/`) are never mistaken for workspace packages.

### `StringMarshal` is two correctly-distinct files — renamed to signal it

The UTF-8/CESU-8-safe string marshaling is genuinely platform-API-specific (`NSString` vs `jbyteArray`), so two files is correct — but the shared name implied a shared util. They are renamed to make the distinction obvious: **`native/ios/RNWidgetHost/NSStringMarshal.h`** (`toNS`/`toStd`) and **`native/android/src/main/cpp/JByteArrayMarshal.h`** (`toStdString`/`toByteArray`). There is no `StringMarshal.h` in `host-core/` — string marshaling is the one thing that legitimately stays per-platform.

### Tests: fixtures are the drift detector, no codegen

`tests/conformance/` loads `protocol/fixtures/*` and asserts. Each impl keeps its **hand-written** types and runs the same goldens:
- **JS** conformance (`color`/`style`/`yoga-parity`/`text-measure`/`errorcard`/`abi`) pins the JS resolvers/serializers.
- **C++ parity oracles** (`host_core_yoga_test.cpp`, `host_core_abi_test.cpp`) hold the native Yoga + ABI shapes to the same goldens.
- The **native harnesses** (`WidgetTreeTest.kt`, `RNWidgetHostTests.swift`) decode `protocol/fixtures/nodes/*` — so the hand-written Swift/Kotlin models are verified against the same wire data without any generated code or separate codegen test.

The `yoga/*.json` fixtures remain the parity oracle that the two native Yoga ports must match — replacing today's hand-maintained 3-way Yoga duplication with a fixture-enforced contract. This kills the highest-value drift (node model, Yoga, fetch-envelope field set, deadline, console-unification, text sizing, error-card shape, color) with shared data + the existing test suites — no schema language, no generators.

**Relevant existing paths this blueprint maps from:** `src/` (→ `packages/`), `android/src/main/cpp/HermesWidgetHost.cpp` and `ios/Sources/RNWidgetHost/RNWidgetHermesHost.mm` (→ split into `native/host-core/` + thin `native/{ios,android}/` shims), `src/types.ts` (→ `reconciler/types.ts`, the hand-written wire types documented in `protocol/PROTOCOL.md`).
