// Simulate replacement at the same path, with the App Group left intact.
import Foundation

@main
enum DevBundleTests {
  static func main() throws {
    let fm = FileManager.default
    let root = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? fm.removeItem(at: root) }
    let app = root.appendingPathComponent("Example.app")
    let widget = app.appendingPathComponent("PlugIns/Widget.appex")
    let group = root.appendingPathComponent("group")
    let legacy = group.appendingPathComponent("rnw-dev-v2/widget.bundle.js")
    func write(_ url: URL) throws {
      try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
      try Data("staged".utf8).write(to: url, options: .atomic)
    }
    try write(legacy)
    try fm.createDirectory(at: widget, withIntermediateDirectories: true)
    let original = DevBundle.url(in: group, bundleURL: app)!
    precondition(!fm.fileExists(atPath: original.path))
    try write(original)
    precondition(DevBundle.url(in: group, bundleURL: widget) == original)
    try fm.moveItem(at: app, to: root.appendingPathComponent("old.app"))
    precondition(DevBundle.url(in: group, bundleURL: widget) == nil)
    try fm.createDirectory(at: widget, withIntermediateDirectories: true)
    let current = DevBundle.url(in: group, bundleURL: widget)!
    precondition(fm.fileExists(atPath: original.path))
    precondition(!fm.fileExists(atPath: current.path))
    try write(DevBundle.url(in: group, bundleURL: app)!)
    precondition(fm.fileExists(atPath: current.path))
  }
}
