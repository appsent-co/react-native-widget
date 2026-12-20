// Widget rendering and action dispatch share a single native Hermes host.

import CoreGraphics
import Foundation
import os
#if canImport(UIKit)
import UIKit
#endif

/// Host environment metrics shared by CoreText text measurement and SwiftUI
/// rendering so Dynamic Type and Dark Mode stay in lockstep.
public enum RNWidgetMetrics {
  /// Current system appearance (`"light"` or `"dark"`).
  public static func currentColorScheme() -> String {
    #if canImport(UIKit)
    return UITraitCollection.current.userInterfaceStyle == .dark ? "dark" : "light"
    #else
    return "light"
    #endif
  }

  /// Dynamic Type text scale factor relative to iOS's canonical 17pt body size.
  /// Returns `1.0` at the default `.large` content-size category.
  public static func currentFontScale() -> CGFloat {
    #if canImport(UIKit)
    let scaled = UIFontMetrics.default.scaledValue(for: 17.0)
    let factor = scaled / 17.0
    return (factor.isFinite && factor > 0) ? factor : 1.0
    #else
    return 1.0
    #endif
  }
}

/// Result of a single-boot render (+ policy read).
public struct RNWidgetRenderOutput: Sendable {
  public let nodes: [WidgetNode]
  public let darkNodes: [WidgetNode]?
  public let json: String
  public let darkJSON: String?
  public let policy: RefreshPolicy
  public let fontScale: CGFloat
  public let ok: Bool
  public let error: String?
}

public enum RNWidgetRuntime {
  // Ignore hot reloads staged by older hosts with an incompatible bridge.
  static let devBundleDirectory = "rnw-dev-v2"

  static let log = Logger(subsystem: "com.appsent.widget", category: "runtime")

  /// Optional production error hook invoked whenever a widget render fails (JS
  /// throw, unregistered widget, OOM, missing bundle, etc.). Consumers can wire
  /// this to Sentry / Crashlytics / telemetry in their extension entry point.
  public static var onRenderError: ((_ widget: String?, _ error: String) -> Void)?

  /// Read the JS bundle source shipped as a resource.
  public static func loadBundleSource(
    named name: String = "widget.bundle",
    ext: String = "js",
    in bundle: Bundle = .main
  ) -> String? {
    guard let url = bundle.url(forResource: name, withExtension: ext) else { return nil }
    return try? String(contentsOf: url, encoding: .utf8)
  }

  /// Resolve the widget bundle to run, preferring precompiled Hermes bytecode
  /// (`.hbc`), which the host `mmap`s read-only with a 2 MB initial heap.
  public static func bundleURL(in bundle: Bundle = .main) -> URL? {
    #if DEBUG
    if let container = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: RNWidgetStorage.appGroup) {
      let staged = container
        .appendingPathComponent(devBundleDirectory, isDirectory: true)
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

  /// Render and read refresh policy in one boot, optionally rendering both appearances.
  public static func renderWithPolicy(
    propsJSON: String = "{}",
    widget: String? = nil,
    cellSize: CGSize,
    colorScheme: String? = nil,
    fontScale: CGFloat? = nil,
    renderBothColorSchemes: Bool = false,
    family: String? = nil,
    configJSON: String? = nil,
    saveLKG: Bool = true,
    in bundle: Bundle = .main
  ) -> RNWidgetRenderOutput {
    performRender(
      propsJSON: propsJSON,
      widget: widget,
      cellSize: cellSize,
      colorScheme: colorScheme ?? RNWidgetMetrics.currentColorScheme(),
      fontScale: fontScale ?? RNWidgetMetrics.currentFontScale(),
      renderBothColorSchemes: renderBothColorSchemes,
      family: family,
      configJSON: configJSON,
      saveLKG: saveLKG,
      loaderDeadlineMs: nil,
      bundle: bundle
    )
  }

  /// Render a registered widget to its node tree (with Yoga frames) for a cell
  /// of `cellSize` points.
  public static func render(
    propsJSON: String = "{}",
    widget: String? = nil,
    cellSize: CGSize,
    colorScheme: String? = nil,
    fontScale: CGFloat? = nil,
    in bundle: Bundle = .main
  ) -> (nodes: [WidgetNode], json: String) {
    let output = renderWithPolicy(
      propsJSON: propsJSON,
      widget: widget,
      cellSize: cellSize,
      colorScheme: colorScheme,
      fontScale: fontScale,
      in: bundle
    )
    return (output.nodes, output.json)
  }

  /// Run the loader, render and read refresh policy in one boot. Call off the main thread.
  public static func loadAndRenderWithPolicy(
    propsJSON: String = "{}",
    widget: String? = nil,
    cellSize: CGSize,
    colorScheme: String? = nil,
    fontScale: CGFloat? = nil,
    renderBothColorSchemes: Bool = false,
    family: String? = nil,
    configJSON: String? = nil,
    saveLKG: Bool = true,
    deadlineMs: Int32 = 8000,
    in bundle: Bundle = .main
  ) -> RNWidgetRenderOutput {
    performRender(
      propsJSON: propsJSON,
      widget: widget,
      cellSize: cellSize,
      colorScheme: colorScheme ?? RNWidgetMetrics.currentColorScheme(),
      fontScale: fontScale ?? RNWidgetMetrics.currentFontScale(),
      renderBothColorSchemes: renderBothColorSchemes,
      family: family,
      configJSON: configJSON,
      saveLKG: saveLKG,
      loaderDeadlineMs: deadlineMs,
      bundle: bundle
    )
  }

  /// Data-driven render returning `(nodes, json)`.
  public static func loadAndRender(
    propsJSON: String = "{}",
    widget: String? = nil,
    cellSize: CGSize,
    colorScheme: String? = nil,
    fontScale: CGFloat? = nil,
    deadlineMs: Int32 = 8000,
    in bundle: Bundle = .main
  ) -> (nodes: [WidgetNode], json: String) {
    let output = loadAndRenderWithPolicy(
      propsJSON: propsJSON,
      widget: widget,
      cellSize: cellSize,
      colorScheme: colorScheme,
      fontScale: fontScale,
      deadlineMs: deadlineMs,
      in: bundle
    )
    return (output.nodes, output.json)
  }

  /// Read a widget's declarative refresh policy. Prefer `renderWithPolicy` /
  /// `loadAndRenderWithPolicy` when rendering to avoid booting Hermes twice.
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

  /// Invoke a named action (sync or async `await fetch()`), atomically merge
  /// any mutated WidgetStorage keys without clobbering concurrent writes, and
  /// return the `{ ok, result|error, state? }` envelope JSON.
  @discardableResult
  public static func invoke(
    name: String,
    paramsJSON: String = "{}",
    deadlineMs: Int32 = 8000,
    in bundle: Bundle = .main
  ) -> String {
    guard let url = bundleURL(in: bundle) else {
      log.error("invoke '\(name, privacy: .public)': widget bundle missing")
      return "{\"ok\":false,\"error\":\"bundle resource missing\"}"
    }
    var envelopeJSON = #"{"ok":false,"error":"storage unavailable"}"#
    do {
      _ = try RNWidgetStorage.updateChecked { current in
        envelopeJSON = RNWidgetHermesHost.invokeAction(
          withBundlePath: url.path,
          name: name,
          params: paramsJSON,
          storage: current,
          deadlineMs: deadlineMs
        )
        let envelope = RNWidgetStorage.parseObject(envelopeJSON)
        guard envelope["ok"] as? Bool != false else {
          log.error("action '\(name, privacy: .public)' failed")
          return current
        }
        guard let state = envelope["state"] as? [String: Any] else { return current }
        return RNWidgetStorage.serializeObject(state)
      }
    } catch {
      log.error("Action storage failed: \(error.localizedDescription, privacy: .public)")
      return #"{"ok":false,"error":"storage unavailable"}"#
    }
    return envelopeJSON
  }

  // MARK: - Rendering

  private static func performRender(
    propsJSON: String,
    widget: String?,
    cellSize: CGSize,
    colorScheme: String,
    fontScale: CGFloat,
    renderBothColorSchemes: Bool,
    family: String?,
    configJSON: String?,
    saveLKG: Bool,
    loaderDeadlineMs: Int32?,
    bundle: Bundle
  ) -> RNWidgetRenderOutput {
    let config = configJSON.map(RNWidgetStorage.parseObject) ?? [:]
    let canonicalConfig = config.isEmpty ? nil : RNWidgetStorage.serializeObject(config)
    let cache = WidgetSnapshotCache(
      widget: widget,
      cellSize: cellSize,
      canonicalConfig: canonicalConfig,
      colorScheme: colorScheme,
      renderBothColorSchemes: renderBothColorSchemes
    )
    guard let url = bundleURL(in: bundle) else {
      let message = "widget bundle (.hbc/.js) not found in this target's resources"
      log.error("widget bundle missing from \(bundle.bundlePath, privacy: .public)")
      return handleRenderFailure(
        cache: cache,
        errorMessage: message,
        debugTreeJSON: errorTreeJSON(message),
        policy: .never,
        fontScale: fontScale
      )
    }

    let storage = RNWidgetStorage.load()
    let result: RNWRenderResult
    if let loaderDeadlineMs {
      var context: [String: Any] = [
        "storage": RNWidgetStorage.parseObject(storage),
        "width": Int(cellSize.width),
        "height": Int(cellSize.height),
        "colorScheme": colorScheme,
        "platform": "ios",
        "osVersion": UIDevice.current.systemVersion,
        "fontScale": Double(fontScale),
      ]
      if let widget, !widget.isEmpty { context["widget"] = widget }
      if let family, !family.isEmpty { context["family"] = family }
      if !config.isEmpty { context["config"] = config }
      result = RNWidgetHermesHost.loadAndRenderWithPolicy(
        atBundlePath: url.path,
        props: propsJSON,
        widgetName: widget,
        width: Double(cellSize.width),
        height: Double(cellSize.height),
        storage: storage,
        context: RNWidgetStorage.serializeObject(context),
        colorScheme: colorScheme,
        fontScale: Double(fontScale),
        renderBothColorSchemes: renderBothColorSchemes,
        family: family,
        config: canonicalConfig,
        deadlineMs: loaderDeadlineMs
      )
    } else {
      result = RNWidgetHermesHost.renderWithPolicy(
        atBundlePath: url.path,
        props: propsJSON,
        widgetName: widget,
        width: Double(cellSize.width),
        height: Double(cellSize.height),
        storage: storage,
        colorScheme: colorScheme,
        fontScale: Double(fontScale),
        renderBothColorSchemes: renderBothColorSchemes,
        family: family,
        config: canonicalConfig
      )
    }

    let policy = RefreshPolicy.decode(result.policyJson)
    guard result.ok else {
      // A failure on the second pass leaves a valid light tree in treeJson.
      let darkError = renderBothColorSchemes ? result.darkTreeJson : nil
      return handleRenderFailure(
        cache: cache,
        errorMessage: result.errorMessage ?? "widget render failed",
        debugTreeJSON: darkError.flatMap { $0.isEmpty ? nil : $0 } ?? result.treeJson,
        policy: policy,
        fontScale: fontScale
      )
    }

    let tree = WidgetSnapshot(json: result.treeJson)
    let darkTree = result.darkTreeJson.map(WidgetSnapshot.init)
    if saveLKG { cache.save(tree, dark: darkTree) }
    return RNWidgetRenderOutput(
      nodes: tree.nodes,
      darkNodes: darkTree?.nodes,
      json: tree.json,
      darkJSON: darkTree?.json,
      policy: policy,
      fontScale: fontScale,
      ok: true,
      error: nil
    )
  }

  private static func handleRenderFailure(
    cache: WidgetSnapshotCache,
    errorMessage: String,
    debugTreeJSON: String,
    policy: RefreshPolicy,
    fontScale: CGFloat
  ) -> RNWidgetRenderOutput {
    let widget = cache.widget
    #if DEBUG
    log.error("render '\(widget ?? "default", privacy: .public)' failed: \(errorMessage, privacy: .public)")
    #else
    log.error("render '\(widget ?? "default", privacy: .public)' failed: \(errorMessage, privacy: .private)")
    #endif
    onRenderError?(widget, errorMessage)

    #if DEBUG
    let tree: WidgetSnapshot? = WidgetSnapshot(json: debugTreeJSON)
    let darkTree: WidgetSnapshot? = nil
    #else
    let (tree, darkTree) = cache.load()
    #endif
    return RNWidgetRenderOutput(
      nodes: tree?.nodes ?? [],
      darkNodes: darkTree?.nodes,
      json: tree?.json ?? "[]",
      darkJSON: darkTree?.json,
      policy: policy,
      fontScale: fontScale,
      ok: false,
      error: errorMessage
    )
  }

  /// A one-Text error card matching the SerializedNode[] shape, serialized via
  /// JSONSerialization so arbitrary error text is always valid JSON.
  private static func errorTreeJSON(_ message: String) -> String {
    let tree: [[String: Any]] = [
      [
        "tag": 1,
        "kind": "element",
        "type": "View",
        "props": [
          "style": [
            "padding": 12,
            "backgroundColor": "rgba(127,29,29,1)",
          ]
        ],
        "children": [
          [
            "tag": 2,
            "kind": "element",
            "type": "Text",
            "props": [
              "style": [
                "color": "rgba(254,202,202,1)",
                "fontSize": 12,
              ]
            ],
            "children": [
              [
                "tag": 3,
                "kind": "text",
                "text": message,
              ]
            ],
          ]
        ],
      ]
    ]
    guard let data = try? JSONSerialization.data(withJSONObject: tree),
          let str = String(data: data, encoding: .utf8)
    else { return "[]" }
    return str
  }
}
