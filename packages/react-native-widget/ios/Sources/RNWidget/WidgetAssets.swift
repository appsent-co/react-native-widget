import Foundation

/// Resolve names against today's container, even if an app update moved it.
public enum WidgetAssets {
  static let prefix = "widget-asset://"
  static let maxBytes = 50 * 1024 * 1024

  private static func container() throws -> URL {
    guard let group = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: RNWidgetStorage.appGroup
    ) else { throw CocoaError(.fileNoSuchFile) }
    return group
  }

  static func target(_ name: String, in group: URL) throws -> URL {
    guard name.range(of: #"\A[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}\z"#, options: .regularExpression) != nil
    else { throw CocoaError(.fileWriteInvalidFileName) }
    let dir = group.appendingPathComponent("rnw-assets", isDirectory: true)
    let url = dir.appendingPathComponent(name)
    for item in [dir, url] where (try? FileManager.default.destinationOfSymbolicLink(atPath: item.path)) != nil {
      throw CocoaError(.fileWriteNoPermission)
    }
    return url
  }

  public static func resolve(_ name: String) throws -> URL? {
    let url = try target(name, in: container())
    return FileManager.default.fileExists(atPath: url.path) ? url : nil
  }

  public static func remove(_ name: String) throws {
    if let url = try resolve(name) { try FileManager.default.removeItem(at: url) }
  }

  public static func save(_ name: String, from source: String) throws {
    let group = try container()
    let target = try target(name, in: group)
    guard let url = URL(string: source), url.isFileURL, (url.host ?? "").isEmpty,
          let local = validatedFile(url, maxBytes: maxBytes)
    else {
      throw NSError(domain: "RNWidgetAssets", code: 1, userInfo: [
        NSLocalizedDescriptionKey: "Expected a nonempty app-local file (file://) up to 50 MiB. Finish writing it before saving."
      ])
    }
    try copy(local, to: target)
  }

  static func validatedFile(_ url: URL, maxBytes: Int) -> URL? {
    let resolved = url.standardizedFileURL.resolvingSymlinksInPath()
    let fm = FileManager.default
    var roots = [fm.temporaryDirectory, Bundle.main.bundleURL]
    if let group = try? container() { roots.append(group) }
    for dir in [FileManager.SearchPathDirectory.cachesDirectory, .documentDirectory, .applicationSupportDirectory] {
      roots += fm.urls(for: dir, in: .userDomainMask)
    }
    guard roots.contains(where: {
      resolved.path.hasPrefix($0.standardizedFileURL.resolvingSymlinksInPath().path + "/")
    }), let values = try? resolved.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
      values.isRegularFile == true, let size = values.fileSize, size > 0, size <= maxBytes
    else { return nil }
    return resolved
  }

  // Copy on disk into the same directory, then atomically swap the name. Readers
  // keep seeing the previous complete file if a download or replacement fails.
  static func copy(_ source: URL, to destination: URL) throws {
    let fm = FileManager.default
    let dir = destination.deletingLastPathComponent()
    try fm.createDirectory(at: dir, withIntermediateDirectories: true)
    let temporary = dir.appendingPathComponent("." + UUID().uuidString)
    defer { try? fm.removeItem(at: temporary) }
    try fm.copyItem(at: source, to: temporary)
    let info = try temporary.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey])
    guard info.isRegularFile == true, info.isSymbolicLink != true,
          let size = info.fileSize, size > 0, size <= maxBytes else {
      throw CocoaError(.fileReadCorruptFile)
    }
    guard rename(temporary.path, destination.path) == 0 else {
      throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
    }
  }
}
