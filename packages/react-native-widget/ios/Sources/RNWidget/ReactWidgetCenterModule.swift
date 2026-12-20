// React Native TurboModule wrapper for ReactWidgetCenter, the app-side push API.
// A thin delegate over the pure-Swift `ReactWidgetCenterEngine`, which holds all
// logic (writing the App-Group store and triggering the WidgetCenter reload) and
// is shared with non-RN hosts. The module is resolved via the codegen spec
// `NativeReactWidgetCenter.ts` and exposed to JS through TurboModule interop via
// the `RCT_EXTERN` registration in the companion `ReactWidgetCenterModule.mm`.
//
// The JS<->native contract is plain JSON strings, so the exported methods take
// `(widgetId, json)`.
//
// This file deliberately does NOT `import React`: all React coupling lives in the
// companion `ReactWidgetCenterModule.mm`, whose `RCT_EXTERN_REMAP_MODULE` category
// supplies the `RCTBridgeModule` conformance + registration (guarded by
// `#if __has_include(<React/RCTBridgeModule.h>)`, so it compiles to nothing
// off-React). Keeping the Swift side React-free avoids building the React clang
// module here — which, with React Native's *prebuilt* React-Core, fails on a
// broken umbrella (`React/CoreModulesPlugins.h`) — and lets this `@objc` class
// compile in every target (the RN app registers it; the extension just ignores it).

import Foundation

// This module ships in its own pod (RNWidgetReactCenter) so React-Core stays out of
// the widget extension; the engine it delegates to lives in the RNWidget pod, hence
// the import. Guarded with canImport so the xcodegen harness (example.old), which
// compiles all of ios/Sources into ONE target with no RNWidget module, still builds
// — there the engine is a same-target symbol.
#if canImport(RNWidget)
import RNWidget
#endif

/// The `ReactWidgetCenter` native module. A plain `@objc` `NSObject` that delegates
/// every call to the shared `ReactWidgetCenterEngine`; `ReactWidgetCenterModule.mm`
/// turns it into an RN module via `RCT_EXTERN_REMAP_MODULE` / `RCT_EXTERN_METHOD`
/// (which also adds the `RCTBridgeModule` conformance for New-Arch interop).
// ObjC class name = `ReactWidgetCenterModule` (matching the `.mm`'s
// RCT_EXTERN_REMAP_MODULE second arg). The JS-visible module name is the REMAP's
// FIRST arg, `ReactWidgetCenter` — so JS still does
// `TurboModuleRegistry.getEnforcing('ReactWidgetCenter')`.
@objc(ReactWidgetCenterModule)
public final class ReactWidgetCenterModule: NSObject {

  /// Replace the state blob and reload. `widgetId` maps to the WidgetKit `kind`;
  /// nil/empty means all widgets.
  @objc(setWidgetState:stateJson:)
  public func setWidgetState(_ widgetId: NSString?, stateJson: NSString) {
    ReactWidgetCenterEngine.setWidgetState(stateJson as String, kind: kind(widgetId))
  }

  /// Shallow-merge top-level keys into the state blob and reload.
  @objc(mergeWidgetState:patchJson:)
  public func mergeWidgetState(_ widgetId: NSString?, patchJson: NSString) {
    ReactWidgetCenterEngine.mergeWidgetState(patchJson as String, kind: kind(widgetId))
  }

  /// Synchronous read of the persisted state blob as a JSON string. Exported as
  /// a blocking-synchronous method so the JS caller gets a value to parse.
  @objc(getWidgetState:)
  public func getWidgetState(_ widgetId: NSString?) -> NSString {
    ReactWidgetCenterEngine.getWidgetState(kind: kind(widgetId)) as NSString
  }

  // React schedules these promise methods on its native module queue. Swift
  // keeps the block ABI here without importing React into the renderer.
  public typealias Resolve = (Any?) -> Void
  public typealias Reject = (String, String, NSError) -> Void

  private func perform(_ resolve: Resolve, _ reject: Reject, _ operation: () throws -> Any?) {
    do { resolve(try operation()) }
    catch { reject("E_WIDGET_STORAGE", error.localizedDescription, error as NSError) }
  }

  @objc(mergeWidgetStateAsync:patchJson:resolve:reject:)
  public func mergeWidgetStateAsync(_ widgetId: NSString?, patchJson: NSString,
                                    resolve: Resolve, reject: Reject) {
    perform(resolve, reject) {
      try ReactWidgetCenterEngine.mergeWidgetStateChecked(patchJson as String, kind: kind(widgetId))
      return nil
    }
  }

  @objc(compareAndRemoveWidgetState:expectedJson:resolve:reject:)
  public func compareAndRemoveWidgetState(_ key: String, expectedJson: String,
                                          resolve: Resolve, reject: Reject) {
    perform(resolve, reject) {
      let removed = try RNWidgetStorage.compareAndRemove(key, expectedJSON: expectedJson)
      if removed { ReactWidgetCenterEngine.reloadWidget() }
      return removed
    }
  }

  @objc(saveWidgetAsset:sourceUri:resolve:reject:)
  public func saveWidgetAsset(_ name: String, sourceUri: String, resolve: Resolve, reject: Reject) {
    perform(resolve, reject) {
      try WidgetAssets.save(name, from: sourceUri)
      return nil
    }
  }

  @objc(getWidgetAsset:resolve:reject:)
  public func getWidgetAsset(_ name: String, resolve: Resolve, reject: Reject) {
    perform(resolve, reject) { try WidgetAssets.resolve(name)?.absoluteString }
  }

  @objc(removeWidgetAsset:resolve:reject:)
  public func removeWidgetAsset(_ name: String, resolve: Resolve, reject: Reject) {
    perform(resolve, reject) {
      try WidgetAssets.remove(name)
      return nil
    }
  }

  /// Re-render without mutating state.
  @objc(reloadWidget:)
  public func reloadWidget(_ widgetId: NSString?) {
    ReactWidgetCenterEngine.reloadWidget(kind: kind(widgetId))
  }

  /// Stage a fresh JS bundle (raw source) for hot reload. DEBUG-only on the engine
  /// side — a no-op in release. Only writes the bundle to the App-Group container;
  /// JS pairs it with a separate `reloadWidget()` to re-render.
  @objc(stageDevBundle:bundleJs:)
  public func stageDevBundle(_ widgetId: NSString?, bundleJs: NSString) {
    ReactWidgetCenterEngine.stageDevBundle(bundleJs as String, kind: kind(widgetId))
  }

  /// Stage a fresh widget bundle as Hermes BYTECODE (base64-encoded) for hot
  /// reload — the opt-in dev-bytecode path. DEBUG-only on the engine side; a
  /// no-op in release. JS pairs it with a separate `reloadWidget()`.
  @objc(stageDevBundleBytecode:bytecodeBase64:)
  public func stageDevBundleBytecode(_ widgetId: NSString?, bytecodeBase64: NSString) {
    ReactWidgetCenterEngine.stageDevBundleBytecode(bytecodeBase64 as String, kind: kind(widgetId))
  }

  /// React calls native modules off the JS thread; none of these touch UIKit, so
  /// they need no main-queue setup.
  @objc public static func requiresMainQueueSetup() -> Bool { false }

  /// Normalize the JS `widgetId` to the engine's `kind?`: an empty/whitespace
  /// string is treated as nil (all widgets).
  private func kind(_ widgetId: NSString?) -> String? {
    guard let id = widgetId as String?, !id.trimmingCharacters(in: .whitespaces).isEmpty
    else { return nil }
    return id
  }
}
