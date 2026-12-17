// The iOS engine behind app-driven widget updates. Pure Swift with no React
// dependency, so it is directly callable/testable; the React module wrapper
// (ReactWidgetCenterModule.swift) delegates to it.
//
// The render is a pure function of (loaded-data + props + WidgetStorage). App
// push funnels through the same path as a widget tap (RNWidgetActionIntent):
//   1. Write the shared store the renderer reads — `RNWidgetStorage`
//      (App-Group UserDefaults), the same blob `RNWidgetRuntime.render` loads and
//      `RNWidgetActionIntent.perform` persists after a tap.
//   2. Trigger a reload via `WidgetCenter.shared` (`reloadAllTimelines()` for no
//      kind, `reloadTimelines(ofKind:)` for one), which re-runs the
//      TimelineProvider's getTimeline and renders against the new state.
//
// This runs in the host app process (where the App Group is shared with the
// extension via `RNWidgetStorage.appGroup`); it is never linked into the headless
// widget extension.
//
// `kind` is the WidgetKit widget kind (the `kind` string a `Widget`'s
// `StaticConfiguration` declares, e.g. "RNWExampleWidget"). `nil` means every
// widget (reloadAllTimelines); a non-nil kind scopes the reload to that one
// widget.
//
// Multi-writer race: the app's mergeWidgetState and a widget tap both mutate the
// one storage blob, so cross-process writes are last-writer-wins. The blob is
// small and writes are rare; the read-modify-write in mergeWidgetState is
// serialized on `queue` so concurrent app-side pushes don't interleave.
//
// App-Group misconfig: RNWidgetStorage logs and falls back to `.standard`
// defaults when the App Group is unavailable, so we rely on that here.

import Foundation
import WidgetKit
import os

public enum ReactWidgetCenterEngine {
  private static let log = Logger(subsystem: "com.appsent.widget", category: "react-widget-center")

  /// Serializes the read-modify-write in `mergeWidgetState` so concurrent
  /// app-side pushes don't lose updates. (Cross-process tap writes are still
  /// last-writer-wins by design.)
  private static let queue = DispatchQueue(label: "com.appsent.widget.react-widget-center")

  /// Replace the persisted widget state wholesale, then ask the OS to re-render.
  /// `stateJSON` must be a JSON object string (the full new blob). The renderer
  /// reads this store, so the next render reflects it.
  public static func setWidgetState(_ stateJSON: String, kind: String? = nil) {
    queue.sync {
      let normalized = normalizeObjectJSON(stateJSON)
      RNWidgetStorage.save(normalized)
      #if DEBUG
      log.info("setWidgetState(kind=\(kind ?? "*", privacy: .public)) -> \(normalized, privacy: .public)")
      #else
      log.info("setWidgetState(kind=\(kind ?? "*", privacy: .public)) bytes=\(normalized.utf8.count)")
      #endif
    }
    reloadWidget(kind: kind)
  }

  /// Shallow-merge `patchJSON`'s top-level keys into the persisted state
  /// atomically (file-coordinated across host app and widget extension), then
  /// re-render. An explicit JSON `null` value deletes that key.
  public static func mergeWidgetState(_ patchJSON: String, kind: String? = nil) {
    queue.sync {
      let merged = RNWidgetStorage.merge(patchJSON)
      #if DEBUG
      log.info(
        "mergeWidgetState(kind=\(kind ?? "*", privacy: .public)) patch=\(patchJSON, privacy: .public) -> \(merged, privacy: .public)")
      #else
      log.info("mergeWidgetState(kind=\(kind ?? "*", privacy: .public)) bytes=\(merged.utf8.count)")
      #endif
    }
    reloadWidget(kind: kind)
  }

  /// Read the persisted widget state as a JSON object string. Returns the stored
  /// blob (or "{}" when unset) — the same value the renderer loads. Never throws.
  public static func getWidgetState(kind _: String? = nil) -> String {
    queue.sync { RNWidgetStorage.load() }
  }

  /// Stage a fresh widget bundle for hot reload by writing it to the App-Group
  /// container at `rnw-dev/widget.bundle.js`, where the render path
  /// (`RNWidgetRuntime.bundleURL`) picks it up — in DEBUG builds ONLY — ahead of
  /// the embedded bundle. The full hermes-engine VM (RNWidget pod) compiles `.js`
  /// SOURCE directly, so the default hot-reload path needs no hermesc/.hbc step.
  ///
  /// This ONLY writes the file; it does NOT reload. The caller (the JS hot-reload
  /// hook) invokes `reloadWidget()` separately so the OS re-renders against the
  /// freshly staged source. Splitting write from reload keeps the write a pure
  /// staging step and mirrors the JS contract.
  ///
  /// Gated on `#if DEBUG` on BOTH sides (here and the read in
  /// `RNWidgetRuntime.bundleURL`): a release build must never write or read a
  /// staged dev bundle, so the function compiles to a no-op there. `kind` is
  /// accepted to mirror the other engine methods / the JS signature, but the
  /// staged file is shared across widgets (the render path keys off the single
  /// `rnw-dev/widget.bundle.js`), so it is currently unused.
  public static func stageDevBundle(_ bundleJS: String, kind: String? = nil) {
    #if DEBUG
    writeStaged(Data(bundleJS.utf8), kind: kind, label: "source")
    #endif
    // Release builds: no-op — never write a staged dev bundle.
  }

  /// Stage a fresh widget bundle as Hermes BYTECODE for hot reload. The bytes
  /// arrive base64-encoded (the RN bridge can't carry raw binary); we decode and
  /// write them to the SAME `rnw-dev/widget.bundle.js` the source path writes. The
  /// widget host mmaps that file and auto-detects bytecode vs. source from its
  /// magic, so no rename/extension change is needed. This is the opt-in
  /// dev-bytecode path (`enableWidgetHotReload({ bytecode: true })`) used to
  /// measure the host's real memory without the source parse/compile transient.
  /// DEBUG-only; a no-op (and a no-op on a malformed payload) otherwise.
  public static func stageDevBundleBytecode(_ bytecodeBase64: String, kind: String? = nil) {
    #if DEBUG
    guard let data = Data(base64Encoded: bytecodeBase64) else {
      log.error("stageDevBundleBytecode: invalid base64 payload; ignoring")
      return
    }
    writeStaged(data, kind: kind, label: "bytecode")
    #endif
    // Release builds: no-op — never write a staged dev bundle.
  }

  #if DEBUG
  /// Shared atomic write for both staging paths. Persists `data` to the App-Group
  /// dev path the renderer reads in DEBUG. `label` ("source"/"bytecode") is only
  /// for the log line; the bytes alone determine how the host runs them.
  private static func writeStaged(_ data: Data, kind: String?, label: String) {
    // Resolve the App-Group container the same way the renderer will read it back
    // — `RNWidgetStorage.appGroup` is the suite the config plugin grants to both
    // the app and the extension. We use the file container (not UserDefaults) so a
    // potentially large bundle lives on disk, not in defaults.
    guard let container = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: RNWidgetStorage.appGroup)
    else {
      log.error(
        "stageDevBundle: App Group '\(RNWidgetStorage.appGroup, privacy: .public)' container unavailable; cannot stage dev bundle")
      return
    }
    let devDir = container.appendingPathComponent("rnw-dev", isDirectory: true)
    let bundleURL = devDir.appendingPathComponent("widget.bundle.js")
    do {
      try FileManager.default.createDirectory(
        at: devDir, withIntermediateDirectories: true)
      // Atomic so a concurrent render never reads a half-written bundle.
      try data.write(to: bundleURL, options: .atomic)
      log.info(
        "stageDevBundle(kind=\(kind ?? "*", privacy: .public), \(label, privacy: .public)) wrote \(data.count) bytes -> \(bundleURL.path, privacy: .public)")
    } catch {
      log.error("stageDevBundle: write failed: \(error.localizedDescription, privacy: .public)")
    }
  }
  #endif

  /// Ask the OS to re-render without changing state. `kind == nil` reloads every
  /// widget (reloadAllTimelines); a non-nil kind scopes to that one widget
  /// (reloadTimelines(ofKind:)).
  public static func reloadWidget(kind: String? = nil) {
    if let kind = kind {
      WidgetCenter.shared.reloadTimelines(ofKind: kind)
      log.info("reloadWidget -> reloadTimelines(ofKind: \(kind, privacy: .public))")
    } else {
      WidgetCenter.shared.reloadAllTimelines()
      log.info("reloadWidget -> reloadAllTimelines()")
    }
  }

  // MARK: - internals

  /// Parse a JSON object string defensively; a malformed/empty/non-object blob
  /// becomes an empty dictionary so the merge/read paths never throw.
  private static func parseObject(_ json: String) -> [String: Any] {
    guard let data = json.data(using: .utf8),
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else {
      #if DEBUG
      log.error("bad object json, treating as empty: \(json, privacy: .public)")
      #else
      log.error("bad object json (bytes=\(json.utf8.count)), treating as empty")
      #endif
      return [:]
    }
    return obj
  }

  /// Serialize a top-level object back to a compact JSON string (sorted keys so
  /// the blob is stable/loggable). Falls back to "{}" on any failure.
  private static func serializeObject(_ obj: [String: Any]) -> String {
    guard let data = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]),
          let str = String(data: data, encoding: .utf8)
    else { return "{}" }
    return str
  }

  /// Re-serialize through JSONSerialization so we persist a canonical object blob
  /// even if the caller sent whitespace/extra text; non-objects collapse to "{}".
  private static func normalizeObjectJSON(_ json: String) -> String {
    serializeObject(parseObject(json))
  }
}
