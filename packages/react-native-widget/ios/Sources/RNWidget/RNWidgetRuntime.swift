// Swift facade over the ObjC++ Hermes host (RNWidgetHermesHost). Loads the JS
// or precompiled `.hbc` bundle from a target's resources, runs the one-shot
// host (single-boot returning both tree and RefreshPolicy), handles
// last-known-good (LKG) snapshot fallback + error hooks in production, and
// persists diff-merged WidgetStorage updates for actions.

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

  /// Single-boot static render + RefreshPolicy read. Eliminates the second
  /// Hermes boot previously needed to read `__RNW_WIDGET_POLICY`.
  /// When `renderBothColorSchemes` is `true`, renders both `"light"` (`nodes`)
  /// and `"dark"` (`darkNodes`) inside the SAME Hermes boot so WidgetKit can
  /// archive both appearances natively.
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
    let scheme = colorScheme ?? RNWidgetMetrics.currentColorScheme()
    let scale = fontScale ?? RNWidgetMetrics.currentFontScale()
    let canonicalConfig = Self.canonicalConfigJSON(configJSON)
    let lkgScope = Self.lkgVariantPrefix(configJSON: canonicalConfig)

    guard let url = bundleURL(in: bundle) else {
      let err = "widget bundle (.hbc/.js) not found in this target's resources"
      log.error("widget bundle missing from \(bundle.bundlePath, privacy: .public)")
      return handleRenderFailure(
        widget: widget,
        cellSize: cellSize,
        colorScheme: scheme,
        renderBothColorSchemes: renderBothColorSchemes,
        lkgScope: lkgScope,
        errorMessage: err,
        debugTreeJSON: Self.errorTreeJSON(err),
        policy: .never,
        fontScale: scale
      )
    }

    let res = RNWidgetHermesHost.renderWithPolicy(
      atBundlePath: url.path,
      props: propsJSON,
      widgetName: widget,
      width: Double(cellSize.width),
      height: Double(cellSize.height),
      storage: RNWidgetStorage.load(),
      colorScheme: scheme,
      fontScale: Double(scale),
      renderBothColorSchemes: renderBothColorSchemes,
      family: family,
      config: canonicalConfig
    )
    return finalizeRender(
      res,
      widget: widget,
      cellSize: cellSize,
      colorScheme: scheme,
      renderBothColorSchemes: renderBothColorSchemes,
      lkgScope: lkgScope,
      fontScale: scale,
      saveLKG: saveLKG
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
    let out = renderWithPolicy(
      propsJSON: propsJSON,
      widget: widget,
      cellSize: cellSize,
      colorScheme: colorScheme,
      fontScale: fontScale,
      in: bundle
    )
    return (out.nodes, out.json)
  }

  /// Single-boot data-driven render + RefreshPolicy read: runs the widget's
  /// async `defineLoader` (`await fetch(...)`), renders with the loaded data,
  /// and reads `__RNW_WIDGET_POLICY` in ONE Hermes boot. Call OFF the main
  /// thread.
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
    let scheme = colorScheme ?? RNWidgetMetrics.currentColorScheme()
    let scale = fontScale ?? RNWidgetMetrics.currentFontScale()
    let canonicalConfig = Self.canonicalConfigJSON(configJSON)
    let lkgScope = Self.lkgVariantPrefix(configJSON: canonicalConfig)

    guard let url = bundleURL(in: bundle) else {
      let err = "widget bundle (.hbc/.js) not found in this target's resources"
      log.error("widget bundle missing from \(bundle.bundlePath, privacy: .public)")
      return handleRenderFailure(
        widget: widget,
        cellSize: cellSize,
        colorScheme: scheme,
        renderBothColorSchemes: renderBothColorSchemes,
        lkgScope: lkgScope,
        errorMessage: err,
        debugTreeJSON: Self.errorTreeJSON(err),
        policy: .never,
        fontScale: scale
      )
    }

    let storage = RNWidgetStorage.load()
    let ctx = Self.buildLoaderContextJSON(
      storageJSON: storage,
      cellSize: cellSize,
      widget: widget,
      colorScheme: scheme,
      fontScale: scale,
      family: family,
      configJSON: canonicalConfig
    )

    let res = RNWidgetHermesHost.loadAndRenderWithPolicy(
      atBundlePath: url.path,
      props: propsJSON,
      widgetName: widget,
      width: Double(cellSize.width),
      height: Double(cellSize.height),
      storage: storage,
      context: ctx,
      colorScheme: scheme,
      fontScale: Double(scale),
      renderBothColorSchemes: renderBothColorSchemes,
      family: family,
      config: canonicalConfig,
      deadlineMs: deadlineMs
    )
    return finalizeRender(
      res,
      widget: widget,
      cellSize: cellSize,
      colorScheme: scheme,
      renderBothColorSchemes: renderBothColorSchemes,
      lkgScope: lkgScope,
      fontScale: scale,
      saveLKG: saveLKG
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
    let out = loadAndRenderWithPolicy(
      propsJSON: propsJSON,
      widget: widget,
      cellSize: cellSize,
      colorScheme: colorScheme,
      fontScale: fontScale,
      deadlineMs: deadlineMs,
      in: bundle
    )
    return (out.nodes, out.json)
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
    let beforeStorage = RNWidgetStorage.load()
    let env = RNWidgetHermesHost.invokeAction(
      withBundlePath: url.path,
      name: name,
      params: paramsJSON,
      storage: beforeStorage,
      deadlineMs: deadlineMs
    )
    if let parsed = Self.parseEnvelope(env), (parsed["ok"] as? Bool) == false {
      let errStr = (parsed["error"] as? String) ?? "unknown error"
      #if DEBUG
      log.error("action '\(name, privacy: .public)' failed: \(errStr, privacy: .public)")
      #else
      log.error("action '\(name, privacy: .public)' failed: \(errStr, privacy: .private)")
      #endif
    }
    persistState(from: env, before: beforeStorage)
    return env
  }

  /// Properly JSON-serialized loader context (never raw string concatenation).
  static func buildLoaderContextJSON(
    storageJSON: String,
    cellSize: CGSize,
    widget: String?,
    colorScheme: String,
    fontScale: CGFloat,
    family: String? = nil,
    configJSON: String? = nil
  ) -> String {
    var dict: [String: Any] = [
      "storage": RNWidgetStorage.parseObject(storageJSON),
      "width": Int(cellSize.width),
      "height": Int(cellSize.height),
      "colorScheme": colorScheme,
      "fontScale": Double(fontScale),
    ]
    if let widget, !widget.isEmpty {
      dict["widget"] = widget
    }
    if let family, !family.isEmpty {
      dict["family"] = family
    }
    if let configJSON, !configJSON.isEmpty {
      let parsedConfig = RNWidgetStorage.parseObject(configJSON)
      if !parsedConfig.isEmpty {
        dict["config"] = parsedConfig
      }
    }
    guard let data = try? JSONSerialization.data(withJSONObject: dict),
          let str = String(data: data, encoding: .utf8)
    else { return "{}" }
    return str
  }

  /// Canonicalize a raw `configJSON` string with sorted keys so semantically
  /// identical JSON objects produce identical LKG cache keys and malformed
  /// inputs are dropped safely before crossing to C++.
  static func canonicalConfigJSON(_ raw: String?) -> String? {
    guard let raw, !raw.isEmpty else { return nil }
    let parsed = RNWidgetStorage.parseObject(raw)
    guard !parsed.isEmpty else { return nil }
    return RNWidgetStorage.serializeObject(parsed)
  }

  /// Deterministic FNV-1a 64-bit hex prefix for config-scoped LKG slots so
  /// configured widget instances with different parameters never clobber each
  /// other's cached snapshot. Returns nil when unconfigured / empty.
  static func lkgVariantPrefix(configJSON: String?) -> String? {
    guard let canonical = canonicalConfigJSON(configJSON) else { return nil }
    var hash: UInt64 = 14695981039346656037
    for byte in canonical.utf8 {
      hash ^= UInt64(byte)
      hash &*= 1099511628211
    }
    return String(format: "cfg_%016llx", hash)
  }

  static func scopedVariant(_ scope: String?, appearance: String? = nil) -> String? {
    switch (scope, appearance) {
    case (nil, nil): return nil
    case (let s?, nil): return s
    case (nil, let a?): return a
    case (let s?, let a?): return "\(s)_\(a)"
    }
  }

  /// A one-Text error card matching the SerializedNode[] shape, serialized via
  /// JSONSerialization so arbitrary error text is always valid JSON.
  static func errorTreeJSON(_ message: String) -> String {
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

  // MARK: - Internals

  private static func finalizeRender(
    _ res: RNWRenderResult,
    widget: String?,
    cellSize: CGSize,
    colorScheme: String,
    renderBothColorSchemes: Bool,
    lkgScope: String?,
    fontScale: CGFloat,
    saveLKG: Bool
  ) -> RNWidgetRenderOutput {
    let policy = RefreshPolicy.decode(res.policyJson)
    if res.ok {
      let nodes = WidgetTree.parse(res.treeJson)
      let darkJSON = res.darkTreeJson
      let darkNodes: [WidgetNode]? = darkJSON.map { WidgetTree.parse($0) }
      if saveLKG && !nodes.isEmpty {
        if !renderBothColorSchemes && colorScheme == "dark" {
          // Single-scheme dark render: res.treeJson holds the dark tree; never
          // overwrite the default/light LKG slot.
          RNWidgetStorage.saveLKG(
            widget: widget,
            cellSize: cellSize,
            variant: scopedVariant(lkgScope, appearance: "dark"),
            treeJSON: res.treeJson
          )
          if lkgScope != nil {
            // Seed the unconfigured dark slot so AppIntentTimelineProvider's
            // intent-less `placeholder(in:)` renders a real snapshot instead of "Loading…".
            RNWidgetStorage.saveLKG(
              widget: widget,
              cellSize: cellSize,
              variant: "dark",
              treeJSON: res.treeJson
            )
          }
        } else {
          RNWidgetStorage.saveLKG(
            widget: widget,
            cellSize: cellSize,
            variant: scopedVariant(lkgScope),
            treeJSON: res.treeJson
          )
          if lkgScope != nil {
            RNWidgetStorage.saveLKG(
              widget: widget,
              cellSize: cellSize,
              variant: nil,
              treeJSON: res.treeJson
            )
          }
          if let darkJSON, let darkNodes, !darkNodes.isEmpty {
            RNWidgetStorage.saveLKG(
              widget: widget,
              cellSize: cellSize,
              variant: scopedVariant(lkgScope, appearance: "dark"),
              treeJSON: darkJSON
            )
            if lkgScope != nil {
              RNWidgetStorage.saveLKG(
                widget: widget,
                cellSize: cellSize,
                variant: "dark",
                treeJSON: darkJSON
              )
            }
          }
        }
      }
      return RNWidgetRenderOutput(
        nodes: nodes,
        darkNodes: darkNodes,
        json: res.treeJson,
        darkJSON: darkJSON,
        policy: policy,
        fontScale: fontScale,
        ok: true,
        error: nil
      )
    }
    // In dual-scheme mode, if the light pass succeeded and the dark pass failed,
    // `res.treeJson` still holds the valid light tree while `res.darkTreeJson`
    // holds the dark error card. Prefer `res.darkTreeJson` for the DEBUG error
    // card so dark-only crashes are not silently swallowed.
    let debugTreeJSON: String
    if renderBothColorSchemes, let darkErr = res.darkTreeJson, !darkErr.isEmpty {
      debugTreeJSON = darkErr
    } else {
      debugTreeJSON = res.treeJson
    }
    return handleRenderFailure(
      widget: widget,
      cellSize: cellSize,
      colorScheme: colorScheme,
      renderBothColorSchemes: renderBothColorSchemes,
      lkgScope: lkgScope,
      errorMessage: res.errorMessage ?? "widget render failed",
      debugTreeJSON: debugTreeJSON,
      policy: policy,
      fontScale: fontScale
    )
  }

  private static func handleRenderFailure(
    widget: String?,
    cellSize: CGSize,
    colorScheme: String,
    renderBothColorSchemes: Bool,
    lkgScope: String?,
    errorMessage: String,
    debugTreeJSON: String,
    policy: RefreshPolicy,
    fontScale: CGFloat
  ) -> RNWidgetRenderOutput {
    #if DEBUG
    log.error("render '\(widget ?? "default", privacy: .public)' failed: \(errorMessage, privacy: .public)")
    #else
    log.error("render '\(widget ?? "default", privacy: .public)' failed: \(errorMessage, privacy: .private)")
    #endif
    onRenderError?(widget, errorMessage)

    #if DEBUG
    return RNWidgetRenderOutput(
      nodes: WidgetTree.parse(debugTreeJSON),
      darkNodes: nil,
      json: debugTreeJSON,
      darkJSON: nil,
      policy: policy,
      fontScale: fontScale,
      ok: false,
      error: errorMessage
    )
    #else
    // Production: substitute size-scoped last-known-good snapshot rather than
    // showing a red developer error card on the user's home screen.
    if !renderBothColorSchemes && colorScheme == "dark" {
      if let darkLkgJSON = RNWidgetStorage.loadLKG(
        widget: widget,
        cellSize: cellSize,
        variant: scopedVariant(lkgScope, appearance: "dark")
      ) {
        let darkLkgNodes = WidgetTree.parse(darkLkgJSON)
        if !darkLkgNodes.isEmpty {
          return RNWidgetRenderOutput(
            nodes: darkLkgNodes,
            darkNodes: nil,
            json: darkLkgJSON,
            darkJSON: nil,
            policy: policy,
            fontScale: fontScale,
            ok: false,
            error: errorMessage
          )
        }
      }
      if let lightLkgJSON = RNWidgetStorage.loadLKG(
        widget: widget,
        cellSize: cellSize,
        variant: scopedVariant(lkgScope)
      ) {
        let lightLkgNodes = WidgetTree.parse(lightLkgJSON)
        if !lightLkgNodes.isEmpty {
          return RNWidgetRenderOutput(
            nodes: lightLkgNodes,
            darkNodes: nil,
            json: lightLkgJSON,
            darkJSON: nil,
            policy: policy,
            fontScale: fontScale,
            ok: false,
            error: errorMessage
          )
        }
      }
    } else if renderBothColorSchemes {
      let lightLkgJSON = RNWidgetStorage.loadLKG(
        widget: widget,
        cellSize: cellSize,
        variant: scopedVariant(lkgScope)
      )
      let lightLkgNodes = lightLkgJSON.map { WidgetTree.parse($0) } ?? []
      let hasLight = !lightLkgNodes.isEmpty

      let darkLkgJSON = RNWidgetStorage.loadLKG(
        widget: widget,
        cellSize: cellSize,
        variant: scopedVariant(lkgScope, appearance: "dark")
      )
      let darkLkgNodes = darkLkgJSON.map { WidgetTree.parse($0) }
      let hasDark = (darkLkgNodes?.isEmpty == false)

      if hasLight || hasDark {
        return RNWidgetRenderOutput(
          nodes: hasLight ? lightLkgNodes : [],
          darkNodes: hasDark ? darkLkgNodes : nil,
          json: hasLight ? lightLkgJSON! : "[]",
          darkJSON: hasDark ? darkLkgJSON : nil,
          policy: policy,
          fontScale: fontScale,
          ok: false,
          error: errorMessage
        )
      }
    } else if let lkgJSON = RNWidgetStorage.loadLKG(
      widget: widget,
      cellSize: cellSize,
      variant: scopedVariant(lkgScope)
    ) {
      let lkgNodes = WidgetTree.parse(lkgJSON)
      if !lkgNodes.isEmpty {
        return RNWidgetRenderOutput(
          nodes: lkgNodes,
          darkNodes: nil,
          json: lkgJSON,
          darkJSON: nil,
          policy: policy,
          fontScale: fontScale,
          ok: false,
          error: errorMessage
        )
      }
    }
    return RNWidgetRenderOutput(
      nodes: [],
      darkNodes: nil,
      json: "[]",
      darkJSON: nil,
      policy: policy,
      fontScale: fontScale,
      ok: false,
      error: errorMessage
    )
    #endif
  }

  private static func parseEnvelope(_ json: String) -> [String: Any]? {
    guard let data = json.data(using: .utf8) else { return nil }
    return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
  }

  /// Pull the `state` object out of an action envelope and apply its diff
  /// atomically via `RNWidgetStorage.applyActionState`.
  private static func persistState(from envelopeJSON: String, before beforeJSON: String) {
    guard let obj = parseEnvelope(envelopeJSON),
          let state = obj["state"], !(state is NSNull),
          let stateData = try? JSONSerialization.data(withJSONObject: state),
          let stateJSON = String(data: stateData, encoding: .utf8)
    else { return }
    RNWidgetStorage.applyActionState(before: beforeJSON, after: stateJSON)
  }
}
