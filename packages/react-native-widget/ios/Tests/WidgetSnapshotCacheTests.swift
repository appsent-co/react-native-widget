// Standalone macOS test for the widget extension's snapshot selection rules.
// Compile alongside WidgetSnapshotCache, WidgetNode and JSONValue.
import Foundation

// Store snapshots in memory to run without App Group entitlements.
enum RNWidgetStorage {
  static var snapshots: [String: String] = [:]

  static func saveLKG(widget: String?, cellSize: CGSize?, variant: String?, treeJSON: String) {
    snapshots[variant ?? "light"] = treeJSON
  }

  static func loadLKG(widget: String?, cellSize: CGSize?, variant: String?) -> String? {
    snapshots[variant ?? "light"]
  }
}

@main
enum WidgetSnapshotCacheTests {
  static func main() {
    let size = CGSize(width: 140, height: 140)
    let light = WidgetSnapshot(json: #"[{"kind":"text","tag":1,"text":"light"}]"#)
    let dark = WidgetSnapshot(json: #"[{"kind":"text","tag":1,"text":"dark"}]"#)
    let dual = WidgetSnapshotCache(widget: "weather", cellSize: size)
    let singleDark = WidgetSnapshotCache(
      widget: "weather", cellSize: size, colorScheme: "dark", renderBothColorSchemes: false
    )
    let singleLight = WidgetSnapshotCache(
      widget: "weather", cellSize: size, colorScheme: "light", renderBothColorSchemes: false
    )

    singleDark.save(dark, dark: nil)
    precondition(singleLight.load().primary == nil)
    precondition(singleDark.load().primary?.json == dark.json)
    precondition(dual.load().primary == nil && dual.load().dark?.json == dark.json)

    singleLight.save(light, dark: nil)
    precondition(dual.load().primary?.json == light.json)
    precondition(dual.load().dark?.json == dark.json)
    RNWidgetStorage.snapshots["dark"] = "invalid"
    precondition(singleDark.load().primary?.json == light.json)
    precondition(dual.load().dark == nil)

    let configured = WidgetSnapshotCache(
      widget: "weather", cellSize: size, canonicalConfig: #"{"city":"Lyon"}"#
    )
    let other = WidgetSnapshotCache(
      widget: "weather", cellSize: size, canonicalConfig: #"{"city":"Paris"}"#
    )
    let unconfigured = RNWidgetStorage.snapshots
    configured.save(light, dark: dark)
    precondition(other.load().primary == nil && other.load().dark == nil)
    precondition(configured.load().primary?.json == light.json)
    precondition(configured.load().dark?.json == dark.json)
    other.save(dark, dark: light)
    precondition(dual.load().primary?.json == unconfigured["light"] && dual.load().dark == nil)
    precondition(RNWidgetStorage.snapshots["dark"] == unconfigured["dark"])

    configured.save(WidgetSnapshot(json: "[]"), dark: light)
    precondition(configured.load().dark?.json == dark.json)
    precondition(configured.load().primary?.json == light.json)
  }
}
