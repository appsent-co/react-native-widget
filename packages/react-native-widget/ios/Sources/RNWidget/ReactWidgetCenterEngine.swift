// App-side widget updates write shared state and request a WidgetKit timeline reload.

import Foundation
import WidgetKit
import os

public enum ReactWidgetCenterEngine {
  private static let log = Logger(subsystem: "com.appsent.widget", category: "react-widget-center")

  // Order app-side pushes. RNWidgetStorage coordinates with extension writers.
  private static let queue = DispatchQueue(label: "com.appsent.widget.react-widget-center")

  /// Replace the persisted widget state wholesale, then ask the OS to re-render.
  /// `stateJSON` must be a JSON object string (the full new blob). The renderer
  /// reads this store, so the next render reflects it.
  public static func setWidgetState(_ stateJSON: String, kind: String? = nil) {
    queue.sync {
      let normalized = RNWidgetStorage.serializeObject(RNWidgetStorage.parseObject(stateJSON))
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

  /// Promise-based app writes only resolve once the shared file is committed.
  public static func mergeWidgetStateChecked(_ patchJSON: String, kind: String?) throws {
    _ = try queue.sync { try RNWidgetStorage.mergeChecked(patchJSON) }
    reloadWidget(kind: kind)
  }

  /// Read the persisted widget state as a JSON object string. Returns the stored
  /// blob (or "{}" when unset) — the same value the renderer loads. Never throws.
  public static func getWidgetState(kind _: String? = nil) -> String {
    queue.sync { RNWidgetStorage.load() }
  }

  /// In debug builds, stage a bundle shared by all widgets. The caller triggers reload.
  public static func stageDevBundle(_ bundleJS: String, kind: String? = nil) {
    #if DEBUG
    writeStaged(Data(bundleJS.utf8), kind: kind, label: "source")
    #endif
  }

  /// The bridge carries binary payloads as Base64. Hermes detects bytecode from the file header.
  public static func stageDevBundleBytecode(_ bytecodeBase64: String, kind: String? = nil) {
    #if DEBUG
    guard let data = Data(base64Encoded: bytecodeBase64) else {
      log.error("stageDevBundleBytecode: invalid base64 payload; ignoring")
      return
    }
    writeStaged(data, kind: kind, label: "bytecode")
    #endif
  }

  #if DEBUG
  private static func writeStaged(_ data: Data, kind: String?, label: String) {
    guard let container = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: RNWidgetStorage.appGroup)
    else {
      log.error(
        "stageDevBundle: App Group '\(RNWidgetStorage.appGroup, privacy: .public)' container unavailable; cannot stage dev bundle")
      return
    }
    guard let bundleURL = DevBundle.url(in: container) else {
      log.error("stageDevBundle: unable to identify the installed app")
      return
    }
    do {
      try FileManager.default.createDirectory(
        at: bundleURL.deletingLastPathComponent(), withIntermediateDirectories: true)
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
    guard #available(iOS 17.0, *) else { return }
    if let kind = kind {
      WidgetCenter.shared.reloadTimelines(ofKind: kind)
      log.info("reloadWidget -> reloadTimelines(ofKind: \(kind, privacy: .public))")
    } else {
      WidgetCenter.shared.reloadAllTimelines()
      log.info("reloadWidget -> reloadAllTimelines()")
    }
  }
}
