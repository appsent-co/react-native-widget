// Swift facade over the ObjC++ Hermes host (RNWidgetHermesHost). Loads the JS
// bundle from a target's resources, runs the one-shot host, and hands back
// parsed nodes (for render) or persists mutated storage (for actions).
//
// Both the app and the widget extension use this: `Bundle.main` inside each
// resolves to that target's bundle, which embeds its own copy of widget.bundle.js.

import CoreGraphics
import Foundation
import os

public enum RNWidgetRuntime {
  static let log = Logger(subsystem: "com.appsent.widget", category: "runtime")

  /// Read the JS bundle source shipped as a resource.
  public static func loadBundleSource(
    named name: String = "widget.bundle",
    ext: String = "js",
    in bundle: Bundle = .main
  ) -> String? {
    guard let url = bundle.url(forResource: name, withExtension: ext) else { return nil }
    return try? String(contentsOf: url, encoding: .utf8)
  }

  /// Resolve the widget bundle to run, preferring precompiled Hermes bytecode.
  /// The lean (compiler-stripped) Hermes VM can ONLY execute `.hbc`; even on a
  /// full VM, bytecode skips the runtime parse/compile step (a memory + latency
  /// win). Falls back to the `.js` source so a non-lean VM still works without a
  /// precompile step. The host `mmap`s this path rather than copying it.
  public static func bundleURL(in bundle: Bundle = .main) -> URL? {
    #if DEBUG
    // Hot-reload override (DEBUG ONLY): if the host app has staged a fresh
    // bundle in the App-Group container, run that instead of the embedded one.
    // The staged file may be `.js` SOURCE (default hot-reload path — the full
    // hermes-engine VM compiles it directly, no hermesc step) OR Hermes BYTECODE
    // (the opt-in dev-bytecode path); the host mmaps whichever bytes are there
    // and auto-detects source vs. bytecode from the magic, so this resolution is
    // identical for both. We resolve the container independently of `bundle`
    // (which points at the embedded resources). This short-circuits BEFORE the
    // embedded `.hbc` so a staged bundle always wins.
    //
    // The extension never fetches or builds the bundle itself — the host app
    // stages the file (via `ReactWidgetCenterEngine.stageDevBundle` /
    // `stageDevBundleBytecode`); here we only read it. In release this whole block
    // disappears, leaving the embedded resolution byte-identical.
    if let container = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: RNWidgetStorage.appGroup) {
      let staged = container
        .appendingPathComponent("rnw-dev", isDirectory: true)
        .appendingPathComponent("widget.bundle.js")
      if FileManager.default.fileExists(atPath: staged.path) {
        log.info("bundleURL: using staged dev bundle \(staged.path, privacy: .public)")
        return staged
      }
    }
    #endif
    if let hbc = bundle.url(forResource: "widget", withExtension: "hbc") {
      return hbc
    }
    return bundle.url(forResource: "widget.bundle", withExtension: "js")
  }

  /// Render a registered widget to its node tree (with Yoga frames) for a cell of
  /// `cellSize` points. Returns the parsed nodes + the raw JSON (handy for logs).
  public static func render(
    propsJSON: String = "{}",
    widget: String? = nil,
    cellSize: CGSize,
    in bundle: Bundle = .main
  ) -> (nodes: [WidgetNode], json: String) {
    guard let url = bundleURL(in: bundle) else {
      log.error("widget bundle missing from \(bundle.bundlePath, privacy: .public)")
      let json = Self.errorTreeJSON("widget bundle (.hbc/.js) not found in this target's resources")
      return (WidgetTree.parse(json), json)
    }
    let json = RNWidgetHermesHost.render(
      withBundlePath: url.path,
      props: propsJSON,
      widgetName: widget,
      width: Double(cellSize.width),
      height: Double(cellSize.height),
      storage: RNWidgetStorage.load()
    )
    return (WidgetTree.parse(json), json)
  }

  /// Data-driven render: boot one Hermes, run the widget's async `defineLoader`
  /// (which may `await fetch(...)`, backed by NSURLSession + the native pump),
  /// then render with the loaded data. BLOCKS up to `deadlineMs` while the pump
  /// waits on the network, so call this OFF the main thread (a background
  /// `Task.detached` / the extension's timeline work). On timeout/failure the
  /// widget renders its placeholder.
  public static func loadAndRender(
    propsJSON: String = "{}",
    widget: String? = nil,
    cellSize: CGSize,
    deadlineMs: Int32 = 8000,
    in bundle: Bundle = .main
  ) -> (nodes: [WidgetNode], json: String) {
    guard let url = bundleURL(in: bundle) else {
      log.error("widget bundle missing from \(bundle.bundlePath, privacy: .public)")
      let json = Self.errorTreeJSON("widget bundle (.hbc/.js) not found in this target's resources")
      return (WidgetTree.parse(json), json)
    }
    // The loader ctx: carry the WidgetStorage snapshot (so the loader can pick a
    // configured value, e.g. a city) plus the cell size + widget name.
    let storage = RNWidgetStorage.load()
    var ctx = "{\"storage\":\(storage),\"width\":\(Int(cellSize.width)),\"height\":\(Int(cellSize.height))"
    if let widget = widget { ctx += ",\"widget\":\"\(widget)\"" }
    ctx += "}"
    let json = RNWidgetHermesHost.loadAndRender(
      withBundlePath: url.path,
      props: propsJSON,
      widgetName: widget,
      width: Double(cellSize.width),
      height: Double(cellSize.height),
      storage: storage,
      context: ctx,
      deadlineMs: deadlineMs
    )
    return (WidgetTree.parse(json), json)
  }

  /// Read a widget's declarative refresh policy. Boots a one-shot Hermes (no
  /// network) and calls `__RNW_WIDGET_POLICY(widget)`, returning the decoded
  /// `RefreshPolicy`. On any failure (missing bundle, host error, undecodable
  /// JSON) it returns `.never`, so the caller (`RNWTimelineProvider`) simply does
  /// not schedule a background refresh. Cheap but boots Hermes, so prefer the
  /// timeline work queue (already off the main thread).
  public static func readPolicy(
    widget: String? = nil,
    in bundle: Bundle = .main
  ) -> RefreshPolicy {
    guard let url = bundleURL(in: bundle) else {
      log.error("readPolicy '\(widget ?? "default", privacy: .public)': bundle missing")
      return .never
    }
    let json = RNWidgetHermesHost.readPolicy(withBundlePath: url.path, widgetName: widget)
    return RefreshPolicy.decode(json)
  }

  /// Invoke a named action (a tap), persist any mutated WidgetStorage `state`,
  /// and return the `{ ok, result|error, state? }` envelope JSON.
  @discardableResult
  public static func invoke(
    name: String,
    paramsJSON: String = "{}",
    in bundle: Bundle = .main
  ) -> String {
    guard let url = bundleURL(in: bundle) else {
      log.error("invoke '\(name, privacy: .public)': widget bundle missing")
      return "{\"ok\":false,\"error\":\"bundle resource missing\"}"
    }
    let env = RNWidgetHermesHost.invokeAction(
      withBundlePath: url.path,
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

  /// A one-Text error card matching the SerializedNode[] shape. No layout frames
  /// — the renderer sizes it to content.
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

  /// Pull the `state` object out of an action envelope and persist it.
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
