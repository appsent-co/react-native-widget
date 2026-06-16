# Rebuild — Phase Progress

Migration of the working react-native-widget PoC into the clean structure (`docs/rebuild/01-folder-tree.md`, `02-host-core-interface.md`).

**Principle:** keep the example rendering + `pnpm test` / `pnpm conformance` green at every step; additive-first; verify each increment. Native builds ARE available here (Xcode 26.5, Android SDK + gradle, clang 21, vendored jsi/hermes/yoga headers), so each phase is build-verified, not just reviewed.

**Driven by:** `/loop in ultracode until all the phases are complete` (self-paced).

- [x] **Phase 0 — Safety net** — DONE + verified. `protocol/PROTOCOL.md` + 35 fixtures + `scripts/generate-fixtures.mjs` + `test/conformance.test.mjs` (35/35 green). Regression net for everything below.
- [x] **Phase 1 — Shared C++ host-core (`native/host-core/`)**
  - [x] 1a — portable core (PlatformHost interfaces, hardened Yoga engine, async pump, errors) created + standalone clang compile-check (0 errors); additive, app untouched. Verified 2026-06-14.
  - [x] 1b — Android host links `rnw_host_core` + adopted shared Yoga (fixes OOB/leak) & error-card; host shrank 932→752 lines; `./gradlew :app:assembleDebug` + `:widget:testDebugUnitTest` GREEN. Verified 2026-06-14.
  - [x] 1c — iOS host compiles `rnw_host_core` + adopted shared Yoga/errors; `.mm` shrank 1115→927; `xcodebuild` (sim) BUILD SUCCEEDED. Verified 2026-06-14.
  - [x] 1d — console + scheduling unified into `rnwcore` (Logger seam; Android moved off source-eval onto the JSI mechanism); both platforms BUILD GREEN, conformance 35/35. Verified 2026-06-14 (build-green verifier false-flagged pre-existing baseline dirt; refuted by mtime check).
  - [x] 1e — bundle-buffer helpers (`bufferFromBytes`/`mmapFile`) → `rnwcore`, adopted both hosts; both build GREEN, conformance 35/35. Verified 2026-06-14.
  - [x] 1f — runtime cradle (boot + heap/`VmConfig`) → `rnwcore`, adopted on render/invoke paths both platforms; load path left inline; both build GREEN. Verified 2026-06-14.
  - [x] 1g — **iOS** load path adopts `rnwcore` pump + `HttpClient`/`Mailbox` seam + `installFetch`; iOS host 851→672 lines; build GREEN + **iOS sim runtime smoke PASSED** (live wttr.in fetch, full pump cycle before-boot→after-eval→after-load→after-render, no crash). Also fixed a minor `settlePass` inFlight-decrement leak in shared `Pump.cpp`. Verified 2026-06-14.
  - [x] 1h — **Android** load path adopts `rnwcore` pump + `HttpClient`/`Mailbox` seam (token table inside `OkHttpHttp`); host 745→522 lines; build GREEN + **emulator smoke PASSED** (live wttr.in load "San Francisco 66° Mist", no native crash, clean teardown). Verified 2026-06-14.
  - [x] 1h-fix — token-scoped the Kotlin transport (`calls` keyed by token; `cancelAll(token)` scoped) + `std::call_once` `ensureFetcher` + comment fix → closed 2 major + 2 minor concurrent-boot races; build GREEN + emulator smoke + threading re-review PASS. Verified 2026-06-14.
  - [x] 1i — extracted `Dispatcher` (render/invoke/load cores) → `rnwcore`; both hosts now THIN SHIMS (iOS 1115→514, Android 931→380); both build GREEN + render/invoke/load runtime smokes PASS (sim + emulator). Verified 2026-06-14.
  - **✅ PHASE 1 COMPLETE** — shared `rnwcore` (PlatformHost/RuntimeCradle/BundleBuffer/HostGlobals/AsyncPump/Errors/Dispatcher); ~1150 dup lines removed; Android Yoga-OOB + fetch concurrency races fixed; all runtime-verified. Infra: iOS sim (iPhone 17 Pro), Android AVD (Pixel_8_API_35), wttr.in HTTP 200.
- [x] **Phase 2 — JS workspace restructure** — packages/*, compilation islands, `resolveStyle` (color→rgba in JS). Verify `pnpm test`/`typecheck`/`conformance` + bundle-island lint.
  - [x] 2a — restructured `src/` → `packages/*` (reconciler/layout/authoring/runtime + published `react-native-widget`); pnpm workspace; `jsonSafe` dedup + `renderRegisteredWidget` split + `installAbi` wrap; bundle FUNCTIONALLY-EQUIVALENT (ABI deep-compare identical, conformance 35/35), `pnpm test`/`typecheck`/`build:bundle` + Android build all GREEN. Verified 2026-06-14.
  - [x] 2b — compilation islands: `./app` widget-center entry (app-only `ReactWidgetCenter` client) kept OUT of the widget bundle via an esbuild `onResolve` guard plugin + a meaningful `bundle-island` lint (negative-control proven); 0 island symbols in bundle, all gates green. Verified 2026-06-14.
  - [x] 2c — `resolveStyle` resolves color → canonical `rgba()` in JS; both native `Style` parsers reduced to one identical `parseRgba` (color divergence FIXED, §10.1-6 resolved); fixtures regen; both build GREEN + smokes show `rgba(15,23,42,1)` rendering. Verified 2026-06-14.
  - **✅ PHASE 2 COMPLETE** — `packages/*` workspace, compilation islands (`./app` excluded + lint), color resolved in JS. Bundle behavior preserved (conformance 35/35).
- [x] **Phase 3 — Native adapter cleanup + packaging**
  - [x] 3a — `borderRadius` parity: Android `WidgetRenderer.buildBox` applies `setViewOutlinePreferredRadius` (matches iOS cornerRadius, positive-only); fixture added (conformance 36/36); build GREEN + on-device path confirmed (`borderRadius applied: 16.0dp`). Verified 2026-06-14.
  - [x] 3b — iOS TimelineProvider extracted into the library (`ios/Sources/RNWidget/RNWTimelineProvider.swift`, generic widget-name-driven; sibling of Android `BaseWidgetProvider`); example 190→63 lines; iOS BUILD SUCCEEDED + sim smoke (app + extension render through the lib provider). Verified 2026-06-14.
  - [x] 3c — vendor consolidated to `native/vendor` (git mv rename, history preserved, HEAD unchanged; lean folded in as `include-lean`/`hermesvmlean.xcframework`); all build paths updated; `.gitattributes` LFS forward config; both build GREEN + conformance 36/36. Verified 2026-06-14.
  - [x] 3d — packaging: `RNWidget.podspec` + SPM `Package.swift` (iOS) + `maven-publish` AAR (Android, published to mavenLocal 3.67MB w/ full POM) + Expo config plugin (`plugin/`); all validated; example still builds. Verified 2026-06-14. (Follow-up noted: manifests vendor full-Hermes; production should swap to lean+`.hbc`.)
  - **✅ PHASE 3 COMPLETE** — borderRadius parity, iOS TimelineProvider in library, vendor consolidated, library publishable (podspec/SPM/AAR/Expo plugin).
- [x] **Phase 4 — Refresh subsystem**
  - [x] 4a — axis A: `Dispatcher::policy` + `readPolicy` (both hosts) read `__RNW_WIDGET_POLICY`; iOS `RefreshPolicy+Timeline.swift` → `TimelineReloadPolicy` (provider reads policy); Android `RefreshScheduler.kt` → WorkManager (≥15min floor). Both build GREEN + smokes (weather→periodic 1800000 enqueued; default→never). Verified 2026-06-14. Follow-ups noted: iOS double-boot per timeline (perf); unbounded scheduler delay (hardening).
  - [x] 4b — axis C: `ReactWidgetCenterEngine` engine (set/merge/get state + reloadWidget) writes the EXACT renderer store + triggers the EXACT tap reload, both platforms; `ReactWidgetCenter` TurboModule + React-guarded registration (excluded from non-RN example); write→render smoke proves count=42 round-trips (Android broadcast even routed back through onUpdate→readPolicy→RefreshScheduler). Build GREEN, island intact, conformance 36/36. Verified 2026-06-14.
  - [x] 4c — self-ticking `Timer` node: `Timer.tsx` (to/from epoch) → SwiftUI `Text(timerInterval:)`/`.timer` (iOS) + RemoteViews `Chronometer` (Android), self-ticks with NO reload/entry/budget; fixture (conformance 37/37); both build GREEN + smokes (Timer renders to native self-ticking view). Verified 2026-06-15.
  - **✅ PHASE 4 COMPLETE** — refresh subsystem: declarative policy (axis A), app-push bridge (axis C), self-ticking Timer.

---

## ✅✅ REBUILD COMPLETE (all phases) — 2026-06-15

Final integration gate, all GREEN:
- **JS**: `pnpm build:bundle` ok · `pnpm test` (smoke/headless/loader/bundle-island/plugin) green · **conformance 37/37** · `pnpm typecheck` clean.
- **Shared C++ host-core**: `compile-check.sh` 0 errors (8 headers + 7 cpp).
- **Android**: `./gradlew :app:assembleDebug :widget:testDebugUnitTest` BUILD SUCCESSFUL.
- **iOS**: `xcodebuild -scheme WidgetExampleApp -sdk iphonesimulator` ** BUILD SUCCEEDED **.

Headline outcomes: two ~1000-line drifted Hermes hosts → one shared `rnwcore` + thin shims (iOS 1115→538, Android 931→404); Android Yoga-OOB + fetch concurrency races fixed; color divergence fixed (resolved in JS); JS in a clean `packages/*` workspace with compilation islands; library publishable (podspec/SPM/AAR/Expo plugin); refresh subsystem built (policy → TimelineReloadPolicy/WorkManager, app-push bridge, Timer node). Everything build- and runtime-verified (sim + emulator) at each step; the Phase-0 protocol+fixtures regression net held throughout.

Nothing committed — all changes are in the working tree for review.
