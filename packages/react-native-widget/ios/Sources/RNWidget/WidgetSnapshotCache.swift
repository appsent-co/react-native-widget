import Foundation

/// Keep the JSON and its decoded tree together when selecting a fallback.
struct WidgetSnapshot {
  let json: String
  let nodes: [WidgetNode]

  init(json: String) {
    self.json = json
    nodes = WidgetTree.parse(json)
  }
}

/// Snapshots are isolated by configuration, appearance and widget dimensions.
struct WidgetSnapshotCache {
  let widget: String?
  private let cellSize: CGSize
  private let scope: String?
  private let darkOnly: Bool
  private let renderBothColorSchemes: Bool

  init(
    widget: String?,
    cellSize: CGSize,
    canonicalConfig: String? = nil,
    colorScheme: String = "light",
    renderBothColorSchemes: Bool = true
  ) {
    self.widget = widget
    self.cellSize = cellSize
    scope = canonicalConfig.map(Self.configPrefix)
    darkOnly = !renderBothColorSchemes && colorScheme == "dark"
    self.renderBothColorSchemes = renderBothColorSchemes
  }

  func save(_ tree: WidgetSnapshot, dark: WidgetSnapshot?) {
    guard !tree.nodes.isEmpty else { return }
    save(tree, appearance: darkOnly ? "dark" : nil)
    if !darkOnly, let dark, !dark.nodes.isEmpty {
      save(dark, appearance: "dark")
    }
  }

  func load() -> (primary: WidgetSnapshot?, dark: WidgetSnapshot?) {
    if darkOnly {
      return (load(appearance: "dark") ?? load(appearance: nil), nil)
    }
    return (load(appearance: nil), renderBothColorSchemes ? load(appearance: "dark") : nil)
  }

  private func save(_ tree: WidgetSnapshot, appearance: String?) {
    RNWidgetStorage.saveLKG(
      widget: widget, cellSize: cellSize, variant: variant(appearance), treeJSON: tree.json
    )
    // WidgetKit requests a placeholder without supplying the configuration intent.
    if scope != nil {
      RNWidgetStorage.saveLKG(
        widget: widget, cellSize: cellSize, variant: appearance, treeJSON: tree.json
      )
    }
  }

  private func load(appearance: String?) -> WidgetSnapshot? {
    guard let json = RNWidgetStorage.loadLKG(
      widget: widget, cellSize: cellSize, variant: variant(appearance)
    ) else { return nil }
    let tree = WidgetSnapshot(json: json)
    return tree.nodes.isEmpty ? nil : tree
  }

  private func variant(_ appearance: String?) -> String? {
    guard let scope else { return appearance }
    return appearance.map { "\(scope)_\($0)" } ?? scope
  }

  // Preserve the existing FNV-1a key for snapshots written by previous versions.
  private static func configPrefix(_ canonical: String) -> String {
    var hash: UInt64 = 14695981039346656037
    for byte in canonical.utf8 {
      hash ^= UInt64(byte)
      hash &*= 1099511628211
    }
    return String(format: "cfg_%016llx", hash)
  }
}
