# Expo migration + config plugin (apple-targets internal reuse) — design contract

This is the authoritative spec for migrating the example to an Expo project and
upgrading the `@appsent-co/react-native-widget` config plugin to set up the native
side, reusing **`@bacons/apple-targets`** *internally* to create the iOS widget
extension target. All authoring must conform to the constants and flows below.

## What changed before this doc

- The previous bare native harness (xcodegen iOS host + gradle Android) was moved
  `example/ → example.old/` (kept for native iteration; it still builds its own
  bundle and the headless/loader/island tests validate it).
- `scripts/build-widget-bundle.mjs` default outputs were repointed to `example.old/`.
  `bundleOptions()` already accepts `entryPoints`/`outfile` overrides — the new Expo
  example reuses it with its own paths.
- `@bacons/apple-targets` was added as a workspace-root devDependency.

## Fixed constants (every file must agree)

| Thing | Value |
|---|---|
| Example app name / slug | `RN Widget Example` / `widget-example` |
| iOS bundle identifier | `com.appsent.widgetexample` |
| Android package | `com.appsent.widgetexample` |
| App Group (default) | `group.<ios.bundleIdentifier>` → `group.com.appsent.widgetexample` |
| iOS widget target dir / name | `targets/widget` (target name `widget`) |
| iOS widget display name | `RN Widget` |
| iOS deployment target | `17.0` |
| Widget bundle filename | `widget.bundle.js` |
| Example bundle build output | `example/widget/dist/widget.bundle.js` |
| Plugin `bundlePath` default | `widget/dist/widget.bundle.js` (relative to projectRoot) |
| Plugin `nativePodPath` default | `../node_modules/@appsent-co/react-native-widget` (relative to `ios/`) |
| Example `nativePodPath` override | `../../` (the in-repo podspec `RNWidget.podspec` lives at repo root) |
| Android provider class (generated) | `<android.package>.RnwWidgetProvider` |
| Android appwidget-info resource | `@xml/rnw_widget_info` |
| Android loading layout resource | `@layout/rnw_widget_loading` |

## How `@bacons/apple-targets` works (verified from node_modules@4.0.7)

- Entry `@bacons/apple-targets/app.plugin` = `withTargetsDir(config, props?)`.
  - `props`: `{ root = "./targets", match = "*", appleTeamId }`.
  - At plugin-eval time it `globSync("targets/*/expo-target.config.@(json|js)", { cwd: config._internal.projectRoot, absolute:true })`, `require()`s each, and creates a target per file. **Files must exist on disk when this runs.**
- A target dir becomes an Xcode 16 `PBXFileSystemSynchronizedRootGroup` (the whole
  folder is included). Excluded from membership: `Info.plist` and the
  `expo-target.config.js` itself. Everything else (our `index.swift`, `widget.bundle.js`,
  `pods.rb`) is included; Xcode classifies `.swift` as source and `.js`/`.rb` as resources.
- `withPodTargetExtension` appends a loader to the **Podfile** that globs
  `<projectRoot>/targets/**/pods.rb` and evals each inside `target '<dirname>' do … end`
  with `podfile_properties` in scope. So `targets/widget/pods.rb` containing
  `pod 'RNWidget', :path => '<nativePodPath>'` attaches the pod to the widget target —
  bringing the renderer sources, `vendored_frameworks` (Hermes xcframework, embedded),
  and `user_target_xcconfig { OTHER_LDFLAGS => -ObjC }` automatically.
- Target config supports: `type`, `name`, `displayName`, `deploymentTarget`,
  `frameworks` (system framework names), `entitlements` (object), `bundleIdentifier`
  (`.suffix` appends to main app id), `colors`, `images`, `icon`. A widget `type`
  auto-mirrors the main app's `config.ios.entitlements` app-groups onto the target
  unless the target config defines them explicitly.

## Plugin design — `plugin/src/withWidget.ts` (rewrite)

```
withWidget(config, props?) =>
  opts = normalizeOpts(props, config)          // resolve defaults from config.ios/android
  projectRoot = config._internal?.projectRoot ?? process.cwd()

  // ── iOS ──────────────────────────────────────────────────────────────────
  // 1. App Group on the Expo config so Expo writes the host-app entitlement AND
  //    apple-targets mirrors it to the widget target. (Mutate config.ios.entitlements.)
  config = withWidgetAppGroupIOS(config, opts)

  if (opts.manageAppleTarget !== false) {
    // 2. Scaffold targets/<name>/ on disk (idempotent — never clobber a file that
    //    exists, so a consumer can customize the Swift). Writes:
    //      expo-target.config.js · index.swift · pods.rb
    ensureIosWidgetTargetScaffold(projectRoot, opts)
    // 3. Reuse apple-targets INTERNALLY (single plugin entry for the consumer).
    config = require('@bacons/apple-targets/app.plugin')(config)
    // 4. Copy the freshly-built bundle into the synchronized target dir at prebuild.
    config = withWidgetBundleIOS(config, opts)   // withDangerousMod('ios')
    // 5. Attach the native module to the MAIN app target too (Podfile mod), so the
    //    ReactWidgetCenter push module compiles in the app process. Best-effort:
    //    inserts `pod 'RNWidget', :path => opts.nativePodPath` under the app target.
    config = withWidgetMainAppPodIOS(config, opts)
  }

  // ── Android ──────────────────────────────────────────────────────────────
  config = withWidgetAndroid(config, opts)       // permission + receiver + generated
                                                 // provider/resources + bundle copy
  return config
```

- `ensureIosWidgetTargetScaffold` writes from templates in `plugin/templates/ios-widget/`.
  - `expo-target.config.js` →
    ```js
    /** @type {import('@bacons/apple-targets/app.plugin').Config} */
    module.exports = {
      type: 'widget',
      name: '<displayName>',
      deploymentTarget: '<iosDeploymentTarget>',
      frameworks: ['SwiftUI', 'WidgetKit'],
      entitlements: { 'com.apple.security.application-groups': ['<appGroup>'] },
    };
    ```
  - `index.swift` → the WidgetBundle (adapted from `example.old/ios/Widget/RNWWidget.swift`)
    but `import RNWidget` (the pod module) for `RNWTimelineProvider` / `RNWWidgetView`.
    **NOTE:** this requires those Swift types in `ios/Sources/RNWidget/*` to be `public`
    so a separate target can use them via `import RNWidget`. Flag this in NOTES; do not
    silently assume internal access works across the module boundary.
  - `pods.rb` → `pod 'RNWidget', :path => '<nativePodPath>'`
- `withWidgetAppGroupIOS`: ensure `config.ios.entitlements['com.apple.security.application-groups']`
  contains `opts.appGroup` (create arrays as needed; dedupe). Keep it pure/idempotent.
- `withWidgetBundleIOS`: `withDangerousMod(['ios', …])` copies `resolve(projectRoot, opts.bundlePath)`
  → `<projectRoot>/targets/<name>/widget.bundle.js` when the source exists (mkdir -p).
- `withWidgetMainAppPodIOS`: `withDangerousMod(['ios', …])` reads `ios/Podfile`, and if it
  doesn't already reference `RNWidget`, inserts `  pod 'RNWidget', :path => '<nativePodPath>'`
  immediately after the first `target '…' do` line. Idempotent.
- `withWidgetAndroid`:
  - `AndroidConfig.Permissions.withPermissions(['android.permission.INTERNET'])`.
  - `withAndroidManifest`: add a `<receiver android:name="<androidWidgetProvider>" exported=true>`
    with APPWIDGET_UPDATE intent-filter + `@xml/<infoResource>` meta-data (idempotent).
  - `withDangerousMod(['android', …])`: generate, when missing —
    - `app/src/main/java/<pkgPath>/RnwWidgetProvider.kt` (extends
      `com.appsent.widget.BaseWidgetProvider`, overrides `createHost` to return
      `HermesWidgetHost(context, "widget.bundle.js")`).
    - `app/src/main/res/xml/rnw_widget_info.xml` (from example.old).
    - `app/src/main/res/layout/rnw_widget_loading.xml` (from example.old loading layout).
    - `app/src/main/res/values/strings.xml` widget_description string (merge, don't clobber).
    - copy `widget.bundle.js` into `app/src/main/assets/`.

`WithWidgetProps` options (all optional): `appGroup`, `iosWidgetTargetName`(='widget'),
`iosWidgetDisplayName`(='RN Widget'), `iosDeploymentTarget`(='17.0'), `bundlePath`,
`nativePodPath`, `manageAppleTarget`(=true), `androidWidgetProvider`,
`androidWidgetInfoResource`(='rnw_widget_info').

## Plugin resolution for the example (package name, not path)

The example references the plugin by package name `@appsent-co/react-native-widget`.
Add `packages/react-native-widget/app.plugin.js` that re-exports the built root plugin:
`module.exports = require('../../plugin/app.plugin.js');` and list `app.plugin.js` in that
package's `files`. (The native podspec staying at repo root is a known mid-rebuild quirk;
the plugin's `nativePodPath` bridges it for the in-repo example via `../../`.)

## New Expo example (`example/`)

- `package.json` — name `widget-example`, `private:true`; deps: `expo`, `react`,
  `react-native`, `@appsent-co/react-native-widget` (`workspace:*`), `@bacons/apple-targets`;
  scripts: `build:widget` (node ./scripts/build-widget.mjs), `prebuild`
  (`pnpm build:widget && expo prebuild --clean`), `ios`, `android`, `start`.
- `app.json` — `expo.name`, `slug`, `ios.bundleIdentifier`, `ios.entitlements`
  app-group, `android.package`, `newArchEnabled:true`, and
  `plugins: [["@appsent-co/react-native-widget", { "nativePodPath": "../../" }]]`.
  Do NOT also list `@bacons/apple-targets` — our plugin composes it internally.
- `App.tsx` — a host RN screen demonstrating the **push API** from
  `@appsent-co/react-native-widget/app`: shows `isWidgetCenterAvailable()`, buttons that
  call `mergeWidgetState({ tempF })` / `reloadWidget()`, and explains the widget renders
  from `widget.bundle.js`.
- `index.js` — `registerRootComponent(App)`.
- `babel.config.js` (`babel-preset-expo`), `metro.config.js` (monorepo-aware:
  `watchFolders=[workspaceRoot]`, `nodeModulesPaths`), `tsconfig.json`, `.gitignore`
  (ignore `/ios`, `/android`, `/targets/widget/Info.plist`, `/widget/dist`).
- `widget/` — copy `index.tsx`, `SampleWidget.tsx`, `WeatherWidget.tsx` from
  `example.old/widget/`.
- `scripts/build-widget.mjs` — import `bundleOptions`, `patchHermesInterop` from the root
  `scripts/build-widget-bundle.mjs`; build with
  `entryPoints:[<example>/widget/index.tsx]`, `outfile:<example>/widget/dist/widget.bundle.js`;
  apply `patchHermesInterop`; write output.
- `README.md` — quickstart: `pnpm install`, `pnpm build:widget`, `pnpm prebuild`,
  `pnpm ios` / `pnpm android`; note app group + that targets/ is generated by the plugin.

## Tests — `test/plugin.test.mjs` (rewrite, must pass with `node`)

Run the plugin against a stub Expo config with a **temp `projectRoot`** wired via
`config._internal = { projectRoot: tmpDir }`. Assert:
- returns a config; `mods.ios` + `mods.android` registered.
- the scaffold was written: `tmpDir/targets/widget/expo-target.config.js`, `index.swift`,
  `pods.rb` exist; `pods.rb` contains `pod 'RNWidget'` and the resolved `nativePodPath`.
- `expo-target.config.js` evaluates to an object with `type:'widget'` and the app group.
- `config.ios.entitlements['com.apple.security.application-groups']` includes the app group.
- apple-targets mods present (e.g. a Podfile mod and the xcode base mod were registered),
  i.e. `withTargetsDir` composed without throwing.
- android: `mods.android.manifest` + a dangerous mod registered.
- idempotency: a second invocation does not throw and does not duplicate the app group.
- cleanup the temp dir. Keep the existing default-invocation + opts-invocation checks.

## Verification boundary (be honest in the final report)

JS-level is fully verifiable here and MUST be green:
`pnpm build:plugin && pnpm typecheck:plugin && pnpm test` (smoke/headless/loader/island/
plugin/conformance). A real `expo prebuild` + `pod install` + `xcodebuild` + gradle build
needs macOS/Xcode/CocoaPods and the example's deps installed — NOT run here. Flag the two
native preconditions that a real build will surface: (a) the widget-facing Swift API in
`ios/Sources/RNWidget` must be `public` to be importable from the apple-targets target;
(b) the in-monorepo podspec lives at repo root, bridged via `nativePodPath: ../../`.

---

## Post-review integration (applied after the build + adversarial review)

The adversarial review surfaced real integration gaps beyond the JS gate; these were
fixed and re-verified:

- **`packages/react-native-widget` was `"type": "module"`** but its `app.plugin.js`
  (the entry Expo `require()`s) is CommonJS → would throw `module is not defined` at
  prebuild. Removed `"type": "module"`.
- **`example` was not a pnpm workspace member** → `workspace:*` couldn't resolve.
  Added `- example` to `pnpm-workspace.yaml`.
- **Android native module was never linked** (the generated `RnwWidgetProvider.kt`
  references `com.appsent.widget.*` and the push API needs `ReactWidgetCenter`
  registered). Added `withWidgetMainAppAndroid`: includes the repo `android/` module as
  `:react-native-widget` (`androidNativeProjectPath`, example override `../../android`),
  adds the `implementation` dep, and registers `RNWidgetReactPackage` in
  `MainApplication`. Mirrors the iOS Podfile attach.
- **Hard-coded App Group** in `RNWidgetStorage.swift` desynced from the config-driven
  entitlement for any non-example bundle id. Now config-driven: the plugin writes
  `RNWAppGroup` into the host app Info.plist **and** the widget target Info.plist
  (scaffolded — apple-targets only writes Info.plist when absent), and
  `RNWidgetStorage.appGroup` reads `RNWAppGroup` (fallback to the example group).
- **iOS deployment target** (the `RNWidget` pod requires 17.0) — instead of relying on
  `expo-build-properties` (SDK-locked, no 55.x line), the plugin raises the Podfile
  `platform :ios` to 17.0 itself (`raisePodfilePlatform`, only ever raises). Removed the
  ineffective `ios.deploymentTarget` key from `app.json`.
- Metro comment fix; example README documents `ios.appleTeamId` (required by
  apple-targets to sign the extension) and `npx expo install --check` for version
  convergence (RN 0.83.6 = Expo SDK 55; react 19.1.0 keeps the repo's pre-existing
  19.1-vs-19.2 peer warning).

**Versions:** example uses `expo ^55.0.0` (→ 55.0.26, ships RN 0.83.6), `react-native
0.83.6`, `react 19.1.0` — aligned with the workspace pins. The widget-facing Swift API
(`RNWTimelineProvider`/`RNWWidgetView`/`RNWEntry`/`RNWRenderMode`) was already `public`.

**Still requires a real macOS/Xcode/Gradle build to confirm** (cannot run here): the
Swift `public` surface compiling across the `import RNWidget` module boundary; `pod
install` with the repo-root podspec via `nativePodPath`; the Gradle module include +
`MainApplication` registration; and final version convergence via `expo install --check`.

---

## Native build verification (done on Xcode 26.5 / Java 21, simulator)

Both platforms build green and iOS **installs, launches, and the home-screen widget
renders the React component** (greeting + live count + `+1`) through Hermes → Yoga →
SwiftUI. Real-build fixes beyond the JS gate (all encoded in the plugin / example /
podspec):

1. **apple-targets target name = `targets/<dir>` name** (its `pods.rb` Podfile loader
   opens `target '<dir>'`); human name → Swift `.configurationDisplayName` + Info.plist.
2. **libc++ link** for the pure-Swift widget extension: scaffold an empty `RNWidgetLink.mm`.
3. **Android**: inject `kotlin-serialization` classpath; raise `minSdk 31` + iOS
   `deploymentTarget 17.0` via `expo-build-properties`.
4. **Reuse RN's Hermes** (`RNWidget.podspec` → `hermes-engine` + `React-jsi`, drop
   `vendored_frameworks`): a 2nd vendored Hermes collided on `dev.hermesengine.*` bundle
   id and failed `simctl install`. Host-core uses only public Hermes/JSI API (as on
   Android).
5. **`ReactWidgetCenterModule.swift` made React-free** (the `.mm` `RCT_EXTERN` supplies
   the RN binding) — `import React` was building the broken prebuilt React-Core umbrella.
6. **metro.config.js**: removed `disableHierarchicalLookup` (breaks pnpm's `.pnpm` store).

**Push module — works on both platforms** (`App.tsx` shows `ReactWidgetCenter:
available`). It's app-only by design (the widget must never pull React-Core):
- **iOS** — a SEPARATE pod `RNWidgetReactCenter.podspec` (`ReactWidgetCenterModule.{swift,mm}`
  + `React-Core` + `RNWidget`) attached to the app Podfile only; `RNWidget` excludes
  those files and stays React-free for the widget. (A subspec fails — CocoaPods shares
  one RNWidget build between app + extension and uses the common React-free subset. The
  `targets/_shared` shim fails too — it links into the extension.) The Swift `@objc`
  name had to be `ReactWidgetCenterModule` to match the `.mm`'s REMAP 2nd arg.
- **Android** — `RNWidgetReactPackage` (already added to `MainApplication` by the
  plugin); fixed `isTurboModule = false` so the legacy `ReactContextBaseJavaModule` is
  bridged by New-Arch TurboModule interop instead of being treated as a codegen
  TurboModule with no binding.

**Android launch crash (fixed):** `@expo/dom-webview@56` (SDK-56) autolinked into the
SDK-55 app referenced a 56-only `expo-modules-core` class (`AnyTypeCache`) →
`ClassNotFoundException`. Excluded it from autolinking + pinned the workspace to one
Expo SDK (root `expo` devDep + pnpm `overrides`).
