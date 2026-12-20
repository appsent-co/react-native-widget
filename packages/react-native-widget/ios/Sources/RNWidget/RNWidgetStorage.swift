// The app and extension coordinate access to the same JSON file in the App Group.
// Keep UserDefaults as a fallback for missing entitlements and legacy installations.

import CoreGraphics
import Foundation
import os

public enum RNWidgetStorage {
  private static let log = Logger(subsystem: "com.appsent.widget", category: "storage")
  private static let lock = NSLock()

  /// App Group shared between the host app and its widget extension, resolved
  /// from the `RNWAppGroup` Info.plist key written by the Expo config plugin.
  public static let appGroup: String =
    (Bundle.main.object(forInfoDictionaryKey: "RNWAppGroup") as? String)
      ?? "group.com.appsent.widgetexample"

  // Darwin notifications cross the app/extension process boundary. They carry
  // no state. An active app re-reads the coordinated file after each signal.
  private static func signalChange() {
    let name = CFNotificationName((appGroup + ".rnw.storage.changed") as CFString)
    CFNotificationCenterPostNotification(CFNotificationCenterGetDarwinNotifyCenter(), name, nil, nil, true)
  }

  private static let legacyKey = "rnw_widget_state"

  private static var containerURL: URL? {
    FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)
  }

  private static var stateFileURL: URL? {
    containerURL?
      .appendingPathComponent("rnw-storage", isDirectory: true)
      .appendingPathComponent("widget_state.json")
  }

  private static var lkgDirectoryURL: URL? {
    containerURL?.appendingPathComponent("rnw-lkg", isDirectory: true)
  }

  private static var fallbackDefaults: UserDefaults {
    if let suite = UserDefaults(suiteName: appGroup) {
      return suite
    }
    log.error(
      "App Group '\(appGroup, privacy: .public)' unavailable; falling back to standard defaults (app/extension storage will NOT be shared)"
    )
    return .standard
  }

  /// The persisted JSON blob (a JSON object string), or "{}" if unset.
  public static func load() -> String {
    lock.lock()
    defer { lock.unlock() }
    return loadUnlocked()
  }

  /// Replace the persisted JSON blob atomically.
  public static func save(_ json: String) {
    update { _ in json }
  }

  /// Atomically read-modify-write the persisted JSON blob inside a single
  /// cross-process `NSFileCoordinator` writing coordination block (plus the
  /// in-process lock), preventing concurrent app/extension writes from
  /// clobbering each other. Returns the newly persisted JSON string.
  @discardableResult
  public static func update(_ transform: (String) -> String) -> String {
    do { return try updateChecked(transform) }
    catch {
      log.error("WidgetStorage.update failed: \(error.localizedDescription, privacy: .public)")
      return "{}"
    }
  }

  public static func compareAndRemove(_ key: String, expectedJSON: String) throws -> Bool {
    let expected = try JSONSerialization.jsonObject(with: Data(expectedJSON.utf8), options: .fragmentsAllowed)
    var removed = false
    _ = try updateChecked { current in
      var state = parseObject(current)
      guard valuesEqual(state[key], expected) else { return current }
      state.removeValue(forKey: key)
      removed = true
      return serializeObject(state)
    }
    return removed
  }

  static func updateChecked(_ transform: (String) -> String) throws -> String {
    lock.lock()
    defer { lock.unlock() }

    guard let url = stateFileURL else {
      let current = fallbackDefaults.string(forKey: legacyKey) ?? "{}"
      let next = transform(current)
      guard next != current else { return current }
      fallbackDefaults.set(next, forKey: legacyKey)
      signalChange()
      return next
    }

    ensureParentDirectory(url)
    var changed = false
    var result: Result<String, Error>?
    var coordError: NSError?
    let coordinator = NSFileCoordinator(filePresenter: nil)
    coordinator.coordinate(writingItemAt: url, options: .forReplacing, error: &coordError) {
      coordinatedURL in
      let current = readStateFileOrMigrate(at: coordinatedURL)
      let next = transform(current)
      result = Result {
        guard next != current else { return current }
        changed = true
        try Data(next.utf8).write(to: coordinatedURL, options: [.atomic])
        return next
      }
    }
    if let coordError { throw coordError }
    guard let result else { throw CocoaError(.fileWriteUnknown) }
    let state = try result.get()
    if changed { signalChange() }
    return state
  }

  /// Shallow-merge `patchJSON`'s top-level keys into the persisted state
  /// atomically. Explicit JSON `null` values delete the corresponding key.
  @discardableResult
  public static func merge(_ patchJSON: String) -> String {
    do { return try mergeChecked(patchJSON) }
    catch {
      log.error("WidgetStorage.merge failed: \(error.localizedDescription, privacy: .public)")
      return "{}"
    }
  }

  static func mergeChecked(_ patchJSON: String) throws -> String {
    let patch = parseObject(patchJSON)
    return try updateChecked { currentJSON in
      var current = parseObject(currentJSON)
      for (key, value) in patch {
        if value is NSNull {
          current.removeValue(forKey: key)
        } else {
          current[key] = value
        }
      }
      return serializeObject(current)
    }
  }

  /// Apply the key-level diff between `beforeJSON` (the snapshot passed into an
  /// action) and `afterJSON` (the mutated state returned by that action) inside
  /// a single atomic transaction. Concurrent updates to *other* keys made while
  /// an async action was running are preserved rather than clobbered.
  @discardableResult
  public static func applyActionState(before beforeJSON: String, after afterJSON: String) -> String {
    applyActionState(before: beforeJSON, after: parseObject(afterJSON))
  }

  @discardableResult
  static func applyActionState(before beforeJSON: String, after: [String: Any]) -> String {
    let before = parseObject(beforeJSON)
    return update { latestJSON in
      var latest = parseObject(latestJSON)
      // Keys added or modified by the action overwrite latest.
      for (key, newVal) in after {
        if !valuesEqual(before[key], newVal) {
          latest[key] = newVal
        }
      }
      // Keys present before the action and removed by it are deleted from latest.
      for key in before.keys where after[key] == nil {
        latest.removeValue(forKey: key)
      }
      return serializeObject(latest)
    }
  }

  /// Reset storage (handy for demos / tests).
  public static func clear() {
    lock.lock()
    defer { lock.unlock() }
    if let url = stateFileURL {
      var coordError: NSError?
      NSFileCoordinator(filePresenter: nil).coordinate(
        writingItemAt: url, options: .forDeleting, error: &coordError
      ) { coordinatedURL in
        try? FileManager.default.removeItem(at: coordinatedURL)
      }
    }
    fallbackDefaults.removeObject(forKey: legacyKey)
    signalChange()
  }

  // MARK: - Last-Known-Good (LKG) snapshot cache

  /// Persist a widget's last-known-good serialized tree JSON scoped by widget
  /// name, cell size, and appearance variant (`nil` for default/light, `"dark"`
  /// for dark mode) so small/medium/large instances and light/dark trees never
  /// clobber each other.
  public static func saveLKG(
    widget: String?,
    cellSize: CGSize? = nil,
    variant: String? = nil,
    treeJSON: String
  ) {
    guard let dir = lkgDirectoryURL else { return }
    let url = dir.appendingPathComponent("\(lkgKey(widget: widget, cellSize: cellSize, variant: variant)).json")
    ensureParentDirectory(url)
    var coordError: NSError?
    NSFileCoordinator(filePresenter: nil).coordinate(
      writingItemAt: url, options: .forReplacing, error: &coordError
    ) { coordinatedURL in
      writeAtomically(treeJSON, to: coordinatedURL)
    }
  }

  /// Load a widget's last-known-good serialized tree JSON, or `nil` if none.
  public static func loadLKG(
    widget: String?,
    cellSize: CGSize? = nil,
    variant: String? = nil
  ) -> String? {
    guard let dir = lkgDirectoryURL else { return nil }
    let url = dir.appendingPathComponent("\(lkgKey(widget: widget, cellSize: cellSize, variant: variant)).json")
    var result: String?
    var coordError: NSError?
    NSFileCoordinator(filePresenter: nil).coordinate(
      readingItemAt: url, options: [], error: &coordError
    ) { coordinatedURL in
      result = try? String(contentsOf: coordinatedURL, encoding: .utf8)
    }
    return result
  }

  /// Clear a widget's cached LKG snapshot.
  public static func clearLKG(
    widget: String?,
    cellSize: CGSize? = nil,
    variant: String? = nil
  ) {
    guard let dir = lkgDirectoryURL else { return }
    let url = dir.appendingPathComponent("\(lkgKey(widget: widget, cellSize: cellSize, variant: variant)).json")
    var coordError: NSError?
    NSFileCoordinator(filePresenter: nil).coordinate(
      writingItemAt: url, options: .forDeleting, error: &coordError
    ) { coordinatedURL in
      try? FileManager.default.removeItem(at: coordinatedURL)
    }
  }

  private static func lkgKey(widget: String?, cellSize: CGSize?, variant: String?) -> String {
    var key = sanitizedKey(widget)
    if let size = cellSize, size.width.isFinite, size.height.isFinite, size.width > 0, size.height > 0 {
      key += "_\(Int(size.width.rounded()))x\(Int(size.height.rounded()))"
    }
    if let variant, !variant.isEmpty {
      key += "_\(sanitizedKey(variant))"
    }
    return key
  }

  // MARK: - Internals

  private static func loadUnlocked() -> String {
    guard let url = stateFileURL else {
      return fallbackDefaults.string(forKey: legacyKey) ?? "{}"
    }
    var result = "{}"
    var coordError: NSError?
    NSFileCoordinator(filePresenter: nil).coordinate(
      readingItemAt: url, options: [], error: &coordError
    ) { coordinatedURL in
      result = readStateFileOrMigrate(at: coordinatedURL)
    }
    if let coordError {
      log.error("WidgetStorage.load coordination failed: \(coordError.localizedDescription, privacy: .public)")
      return fallbackDefaults.string(forKey: legacyKey) ?? "{}"
    }
    return result
  }

  private static func readStateFileOrMigrate(at url: URL) -> String {
    if let text = try? String(contentsOf: url, encoding: .utf8), !text.isEmpty {
      return text
    }
    // Seamless one-time migration from legacy UserDefaults storage.
    if let suite = UserDefaults(suiteName: appGroup),
       let legacy = suite.string(forKey: legacyKey), !legacy.isEmpty {
      return legacy
    }
    return "{}"
  }

  private static func ensureParentDirectory(_ url: URL) {
    let dir = url.deletingLastPathComponent()
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
  }

  private static func writeAtomically(_ text: String, to url: URL) {
    do {
      try Data(text.utf8).write(to: url, options: [.atomic])
    } catch {
      log.error("WidgetStorage atomic write failed: \(error.localizedDescription, privacy: .public)")
    }
  }

  private static func sanitizedKey(_ widget: String?) -> String {
    let raw = (widget?.isEmpty == false) ? widget! : "default"
    return raw.map { ch -> Character in
      (ch.isASCII && (ch.isLetter || ch.isNumber || ch == "_" || ch == "-")) ? ch : "_"
    }.reduce(into: "") { $0.append($1) }
  }

  static func parseObject(_ json: String) -> [String: Any] {
    guard let obj = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any] else {
      #if DEBUG
      log.error("bad object json, treating as empty: \(json, privacy: .public)")
      #else
      log.error("bad object json (bytes=\(json.utf8.count)), treating as empty")
      #endif
      return [:]
    }
    return obj
  }

  static func serializeObject(_ obj: [String: Any]) -> String {
    guard let data = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys])
    else { return "{}" }
    return String(decoding: data, as: UTF8.self)
  }

  private static func valuesEqual(_ a: Any?, _ b: Any?) -> Bool {
    guard let a, let b else { return a == nil && b == nil }
    guard let da = try? JSONSerialization.data(withJSONObject: [a], options: [.sortedKeys]),
          let db = try? JSONSerialization.data(withJSONObject: [b], options: [.sortedKeys])
    else { return false }
    return da == db
  }
}
