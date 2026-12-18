import Foundation

@main
enum WidgetAssetsTests {
  static func main() throws {
    let fm = FileManager.default
    let root = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try fm.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? fm.removeItem(at: root) }
    let source = root.appendingPathComponent("source")
    let file = try WidgetAssets.target("logo.v2.png", in: root)
    for bad in ["", "../a", "nested/a", ".temp", "a%2Fb", "a\n", String(repeating: "a", count: 129)] {
      precondition((try? WidgetAssets.target(bad, in: root)) == nil)
    }
    for text in ["first", "second"] {
      try Data(text.utf8).write(to: source)
      precondition(WidgetAssets.validatedFile(source, maxBytes: 6) != nil)
      precondition(WidgetAssets.validatedFile(source, maxBytes: 4) == nil)
      try WidgetAssets.copy(source, to: file)
      precondition((try? Data(contentsOf: file)) == Data(text.utf8))
    }
    try Data().write(to: source)
    precondition((try? WidgetAssets.copy(source, to: file)) == nil)
    precondition((try? Data(contentsOf: file)) == Data("second".utf8))
    let dir = file.deletingLastPathComponent()
    precondition((try? fm.contentsOfDirectory(atPath: dir.path)) == [file.lastPathComponent])
    let link = dir.appendingPathComponent("link")
    try fm.createSymbolicLink(at: link, withDestinationURL: file)
    precondition((try? WidgetAssets.target("link", in: root)) == nil)
  }
}
