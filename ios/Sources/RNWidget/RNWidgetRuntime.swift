// Swift facade over the ObjC++ Hermes host (RNWidgetHermesHost) — the iOS
// sibling of android/.../WidgetHost.kt + the provider's render/invoke glue.
// Loads the JS bundle from a target's resources, runs the one-shot host, and
// hands back parsed nodes (for render) or persists mutated storage (for actions).
//
// Both the app and the widget extension use this: `Bundle.main` inside each
// resolves to that target's bundle, which embeds its own copy of widget.bundle.js.

import CoreGraphics
import Foundation
import os

public enum RNWidgetRuntime {
  static let log = Logger(subsystem: "com.appsent.widget", category: "runtime")

  /// Read the JS bundle source shipped as a resource. The bundle is the SAME
  /// artifact the Android host evaluates (built by scripts/build-widget-bundle.mjs).
  public static func loadBundleSource(
    named name: String = "widget.bundle",
    ext: String = "js",
    in bundle: Bundle = .main
  ) -> String? {
    guard let url = bundle.url(forResource: name, withExtension: ext) else { return nil }
    return try? String(contentsOf: url, encoding: .utf8)
  }

  /// Render a registered widget to its node tree (with Yoga frames) for a cell of
  /// `cellSize` points. Returns the parsed nodes + the raw JSON (handy for logs).
  public static func render(
    propsJSON: String = "{}",
    widget: String? = nil,
    cellSize: CGSize,
    in bundle: Bundle = .main
  ) -> (nodes: [WidgetNode], json: String) {
    guard let src = loadBundleSource(in: bundle) else {
      log.error("widget.bundle.js missing from \(bundle.bundlePath, privacy: .public)")
      let json = Self.errorTreeJSON("widget.bundle.js not found in this target's resources")
      return (WidgetTree.parse(json), json)
    }
    let json = RNWidgetHermesHost.render(
      withBundle: src,
      props: propsJSON,
      widgetName: widget,
      width: Double(cellSize.width),
      height: Double(cellSize.height),
      storage: RNWidgetStorage.load()
    )
    return (WidgetTree.parse(json), json)
  }

  /// Invoke a named action (a tap), persist any mutated WidgetStorage `state`,
  /// and return the `{ ok, result|error, state? }` envelope JSON. Mirrors
  /// BaseWidgetProvider.handleAction's load → invoke → extractState → save.
  @discardableResult
  public static func invoke(
    name: String,
    paramsJSON: String = "{}",
    in bundle: Bundle = .main
  ) -> String {
    guard let src = loadBundleSource(in: bundle) else {
      log.error("invoke '\(name, privacy: .public)': widget.bundle.js missing")
      return "{\"ok\":false,\"error\":\"bundle resource missing\"}"
    }
    let env = RNWidgetHermesHost.invokeAction(
      withBundle: src,
      name: name,
      params: paramsJSON,
      storage: RNWidgetStorage.load()
    )
    // Surface action failures (the envelope's ok flag) rather than silently
    // reloading on a no-op, which would look like a dead button.
    if env.contains("\"ok\":false") {
      log.error("action '\(name, privacy: .public)' failed: \(env, privacy: .public)")
    }
    persistState(from: env)
    return env
  }

  /// A one-Text error card matching the SerializedNode[] shape (mirrors the host
  /// + registerWidget error cards). No layout frames — the renderer sizes it to
  /// content.
  static func errorTreeJSON(_ message: String) -> String {
    let esc = message
      .replacingOccurrences(of: "\\", with: "\\\\")
      .replacingOccurrences(of: "\"", with: "\\\"")
    return "[{\"tag\":1,\"kind\":\"element\",\"type\":\"View\",\"props\":{\"style\":"
      + "{\"padding\":12,\"backgroundColor\":\"#7F1D1D\"}},\"children\":[{\"tag\":2,"
      + "\"kind\":\"element\",\"type\":\"Text\",\"props\":{\"style\":{\"color\":"
      + "\"#FECACA\",\"fontSize\":12}},\"children\":[{\"tag\":3,\"kind\":\"text\","
      + "\"text\":\"\(esc)\"}]}]}]"
  }

  /// Pull the `state` object out of an action envelope and persist it (mirrors
  /// extractState in BaseWidgetProvider).
  private static func persistState(from envelopeJSON: String) {
    guard let data = envelopeJSON.data(using: .utf8),
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let state = obj["state"], !(state is NSNull),
          let stateData = try? JSONSerialization.data(withJSONObject: state),
          let stateJSON = String(data: stateData, encoding: .utf8)
    else { return }
    RNWidgetStorage.save(stateJSON)
  }
}
