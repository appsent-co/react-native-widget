#if DEBUG
import Foundation

enum DevBundle {
  // The app writes and its extensions read. Use the enclosing installed .app,
  // since extension paths differ and debug installs often reuse build numbers.
  static func url(in container: URL, bundleURL: URL = Bundle.main.bundleURL) -> URL? {
    var app = bundleURL
    while app.pathExtension != "app" {
      let parent = app.deletingLastPathComponent()
      guard parent.path != app.path else { return nil }
      app = parent
    }
    guard let attributes = try? FileManager.default.attributesOfItem(atPath: app.path),
          let inode = attributes[.systemFileNumber] as? NSNumber,
          let created = attributes[.creationDate] as? Date else { return nil }
    let install = "\(inode)-\(created.timeIntervalSince1970.bitPattern)"
    return container.appendingPathComponent("rnw-dev-v3", isDirectory: true)
      .appendingPathComponent(install, isDirectory: true)
      .appendingPathComponent("widget.bundle.js")
  }
}
#endif
