// Reusable WidgetKit glue: consumers declare a widget with its registered name
// instead of re-inlining the Hermes boot, the entry, and the reload policy.
//
// `getTimeline` performs a SINGLE Hermes boot returning both `(tree, policy)`
// via `RNWidgetRuntime.renderWithPolicy` / `loadAndRenderWithPolicy`, avoiding
// double-boot Jetsam pressure in the ~30 MB extension.
// `getSnapshot` for `.load` widgets renders the widget's static placeholder
// (without hitting the network) instead of a black "Loading…" screen.

import AppIntents
import CoreGraphics
import SwiftUI
import WidgetKit

/// Canonical cross-platform family string matching JS `WidgetFamily`.
public enum RNWWidgetFamily {
  public static func name(for family: WidgetFamily) -> String {
    if family == .systemSmall { return "systemSmall" }
    if family == .systemMedium { return "systemMedium" }
    if family == .systemLarge { return "systemLarge" }
    if family == .systemExtraLarge { return "systemExtraLarge" }
    if family == .accessoryCircular { return "accessoryCircular" }
    if family == .accessoryRectangular { return "accessoryRectangular" }
    if family == .accessoryInline { return "accessoryInline" }
    return "systemMedium"
  }
}

/// The timeline entry every RNWidget carries: a pre-rendered tree (the Hermes
/// boot + Yoga pass already ran in getTimeline, off the View body, which must
/// stay synchronous), an optional dark-appearance tree produced inside the SAME
/// single Hermes boot so WidgetKit can archive Light + Dark natively, the cell
/// size that tree was laid out for, and the Dynamic Type `fontScale` used
/// during CoreText measurement.
public struct RNWEntry: TimelineEntry {
  public let date: Date
  public let nodes: [WidgetNode]
  public let darkNodes: [WidgetNode]?
  public let cellSize: CGSize
  public let fontScale: CGFloat

  public init(
    date: Date = Date(),
    nodes: [WidgetNode] = [],
    cellSize: CGSize = .zero,
    fontScale: CGFloat = RNWidgetMetrics.currentFontScale(),
    darkNodes: [WidgetNode]? = nil
  ) {
    self.date = date
    self.nodes = nodes
    self.darkNodes = darkNodes
    self.cellSize = cellSize
    self.fontScale = fontScale
  }
}

/// How the entry's tree is produced:
/// - `.render`: a synchronous registered-widget render.
/// - `.load`: the data-driven path that runs the widget's async loader
///   (`await fetch(...)`) and blocks on the network, so it runs off the main
///   thread in getTimeline.
public enum RNWRenderMode: Sendable {
  case render(propsJSON: String)
  case load

  /// The static render with no extra props (the common case).
  public static let render = RNWRenderMode.render(propsJSON: "{}")
}

/// An explicit reload override a consumer may pin instead of the JS-declared
/// RefreshPolicy.
public enum RNWReload: Sendable {
  case never
  case after(minutes: Double)
  case atEnd

  func timelinePolicy(now: Date) -> TimelineReloadPolicy {
    switch self {
    case .never: return .never
    case .after(let minutes): return .after(now.addingTimeInterval(minutes * 60))
    case .atEnd: return .atEnd
    }
  }
}

/// A reusable TimelineProvider driven by a widget NAME.
public struct RNWTimelineProvider: TimelineProvider {
  public let widgetName: String?
  public let mode: RNWRenderMode
  public let reloadOverride: RNWReload?

  public init(
    widgetName: String? = nil,
    mode: RNWRenderMode = .render,
    reloadOverride: RNWReload? = nil
  ) {
    self.widgetName = widgetName
    self.mode = mode
    self.reloadOverride = reloadOverride
  }

  public func placeholder(in context: Context) -> RNWEntry {
    // Fast synchronous placeholder: if a size-scoped last-known-good tree is
    // cached on disk we can display it immediately; otherwise empty -> fallback.
    // Load light and dark slots independently so a dark-only LKG still renders
    // in Dark Mode without polluting light mode.
    let size = context.displaySize
    let fontScale = RNWidgetMetrics.currentFontScale()
    let lightNodes = RNWidgetStorage
      .loadLKG(widget: widgetName, cellSize: size)
      .map { WidgetTree.parse($0) } ?? []
    let darkNodes = RNWidgetStorage
      .loadLKG(widget: widgetName, cellSize: size, variant: "dark")
      .map { WidgetTree.parse($0) }
    let hasDark = (darkNodes?.isEmpty == false)
    if !lightNodes.isEmpty || hasDark {
      return RNWEntry(
        date: Date(),
        nodes: lightNodes,
        cellSize: size,
        fontScale: fontScale,
        darkNodes: hasDark ? darkNodes : nil
      )
    }
    return RNWEntry(date: Date(), nodes: [], cellSize: size, fontScale: fontScale)
  }

  public func getSnapshot(in context: Context, completion: @escaping (RNWEntry) -> Void) {
    // Gallery preview / snapshot. Both `.render` and `.load` render via the
    // fast static path (no network): `.load` renders the widget's own static
    // placeholder (component called with `data == undefined`) instead of a
    // black "Loading…" card. Capture trait metrics BEFORE dispatching to GCD
    // (UITraitCollection.current is thread-local and defaults to .unspecified
    // on background worker threads). Never overwrite live LKG from a gallery
    // preview or `.load` static placeholder.
    let size = context.displaySize
    let family = RNWWidgetFamily.name(for: context.family)
    let widgetName = self.widgetName
    let capturedScheme = RNWidgetMetrics.currentColorScheme()
    let capturedFontScale = RNWidgetMetrics.currentFontScale()
    let propsJSON: String
    let allowSaveLKG: Bool
    switch mode {
    case .render(let p):
      propsJSON = p
      allowSaveLKG = !context.isPreview
    case .load:
      propsJSON = "{}"
      allowSaveLKG = false
    }
    DispatchQueue.global(qos: .userInitiated).async {
      let out = RNWidgetRuntime.renderWithPolicy(
        propsJSON: propsJSON,
        widget: widgetName,
        cellSize: size,
        colorScheme: capturedScheme,
        fontScale: capturedFontScale,
        renderBothColorSchemes: true,
        family: family,
        saveLKG: allowSaveLKG
      )
      completion(
        RNWEntry(
          date: Date(),
          nodes: out.nodes,
          cellSize: size,
          fontScale: out.fontScale,
          darkNodes: out.darkNodes
        )
      )
    }
  }

  public func getTimeline(in context: Context, completion: @escaping (Timeline<RNWEntry>) -> Void) {
    let size = context.displaySize
    let family = RNWWidgetFamily.name(for: context.family)
    let widgetName = self.widgetName
    let mode = self.mode
    let reloadOverride = self.reloadOverride
    // Capture system trait metrics on WidgetKit's entry thread before hopping
    // to a background GCD queue.
    let capturedScheme = RNWidgetMetrics.currentColorScheme()
    let capturedFontScale = RNWidgetMetrics.currentFontScale()

    DispatchQueue.global(qos: .userInitiated).async {
      // SINGLE Hermes boot returning light + dark trees AND declarative
      // RefreshPolicy (so WidgetKit archives both Light and Dark variants
      // natively without ever needing a second Hermes boot).
      let out: RNWidgetRenderOutput
      switch mode {
      case .render(let propsJSON):
        out = RNWidgetRuntime.renderWithPolicy(
          propsJSON: propsJSON,
          widget: widgetName,
          cellSize: size,
          colorScheme: capturedScheme,
          fontScale: capturedFontScale,
          renderBothColorSchemes: true,
          family: family
        )
      case .load:
        out = RNWidgetRuntime.loadAndRenderWithPolicy(
          widget: widgetName,
          cellSize: size,
          colorScheme: capturedScheme,
          fontScale: capturedFontScale,
          renderBothColorSchemes: true,
          family: family
        )
      }
      completion(
        Self.buildTimeline(
          output: out,
          cellSize: size,
          widgetName: widgetName,
          reloadOverride: reloadOverride
        )
      )
    }
  }

  static func buildTimeline(
    output: RNWidgetRenderOutput,
    cellSize: CGSize,
    widgetName: String?,
    reloadOverride: RNWReload?
  ) -> Timeline<RNWEntry> {
    let now = Date()
    if let override = reloadOverride {
      let entry = RNWEntry(
        date: now,
        nodes: output.nodes,
        cellSize: cellSize,
        fontScale: output.fontScale,
        darkNodes: output.darkNodes
      )
      return Timeline(entries: [entry], policy: override.timelinePolicy(now: now))
    }
    let policy = output.policy
    #if DEBUG
    RNWidgetRuntime.log.info(
      "policy '\(widgetName ?? "default", privacy: .public)' -> \(String(describing: policy), privacy: .public)"
    )
    #endif
    let dates = policy.entryDates(now: now)
    let entries = dates.map {
      RNWEntry(
        date: $0,
        nodes: output.nodes,
        cellSize: cellSize,
        fontScale: output.fontScale,
        darkNodes: output.darkNodes
      )
    }
    let reloadPolicy = policy.timelineReloadPolicy(now: now)
    return Timeline(entries: entries, policy: reloadPolicy)
  }
}

/// Reusable AppIntentTimelineProvider (iOS 17+) for configurable widgets.
/// Encodes the user's `WidgetConfigurationIntent` parameters into canonical
/// JSON and threads both `ctx.config` and `family` into JS render context,
/// component props, and `defineLoader(ctx)`.
@available(iOS 17.0, *)
public struct RNWAppIntentTimelineProvider<Intent: WidgetConfigurationIntent>: AppIntentTimelineProvider {
  public let widgetName: String?
  public let mode: RNWRenderMode
  public let reloadOverride: RNWReload?
  public let configEncoder: @Sendable (Intent) -> [String: Any]

  public init(
    widgetName: String? = nil,
    mode: RNWRenderMode = .render,
    reloadOverride: RNWReload? = nil,
    configEncoder: @escaping @Sendable (Intent) -> [String: Any]
  ) {
    self.widgetName = widgetName
    self.mode = mode
    self.reloadOverride = reloadOverride
    self.configEncoder = configEncoder
  }

  public func placeholder(in context: Context) -> RNWEntry {
    let size = context.displaySize
    let fontScale = RNWidgetMetrics.currentFontScale()
    let lightNodes = RNWidgetStorage
      .loadLKG(widget: widgetName, cellSize: size)
      .map { WidgetTree.parse($0) } ?? []
    let darkNodes = RNWidgetStorage
      .loadLKG(widget: widgetName, cellSize: size, variant: "dark")
      .map { WidgetTree.parse($0) }
    let hasDark = (darkNodes?.isEmpty == false)
    if !lightNodes.isEmpty || hasDark {
      return RNWEntry(
        date: Date(),
        nodes: lightNodes,
        cellSize: size,
        fontScale: fontScale,
        darkNodes: hasDark ? darkNodes : nil
      )
    }
    return RNWEntry(date: Date(), nodes: [], cellSize: size, fontScale: fontScale)
  }

  public func snapshot(for configuration: Intent, in context: Context) async -> RNWEntry {
    let size = context.displaySize
    let family = RNWWidgetFamily.name(for: context.family)
    let configJSON = Self.encodeConfig(configEncoder(configuration))
    let capturedScheme = RNWidgetMetrics.currentColorScheme()
    let capturedFontScale = RNWidgetMetrics.currentFontScale()
    let propsJSON: String
    let allowSaveLKG: Bool
    switch mode {
    case .render(let p):
      propsJSON = p
      allowSaveLKG = !context.isPreview
    case .load:
      propsJSON = "{}"
      allowSaveLKG = false
    }
    let widgetName = self.widgetName
    return await withCheckedContinuation { continuation in
      DispatchQueue.global(qos: .userInitiated).async {
        let out = RNWidgetRuntime.renderWithPolicy(
          propsJSON: propsJSON,
          widget: widgetName,
          cellSize: size,
          colorScheme: capturedScheme,
          fontScale: capturedFontScale,
          renderBothColorSchemes: true,
          family: family,
          configJSON: configJSON,
          saveLKG: allowSaveLKG
        )
        continuation.resume(
          returning: RNWEntry(
            date: Date(),
            nodes: out.nodes,
            cellSize: size,
            fontScale: out.fontScale,
            darkNodes: out.darkNodes
          )
        )
      }
    }
  }

  public func timeline(for configuration: Intent, in context: Context) async -> Timeline<RNWEntry> {
    let size = context.displaySize
    let family = RNWWidgetFamily.name(for: context.family)
    let configJSON = Self.encodeConfig(configEncoder(configuration))
    let capturedScheme = RNWidgetMetrics.currentColorScheme()
    let capturedFontScale = RNWidgetMetrics.currentFontScale()
    let widgetName = self.widgetName
    let mode = self.mode
    let reloadOverride = self.reloadOverride

    return await withCheckedContinuation { continuation in
      DispatchQueue.global(qos: .userInitiated).async {
        let out: RNWidgetRenderOutput
        switch mode {
        case .render(let propsJSON):
          out = RNWidgetRuntime.renderWithPolicy(
            propsJSON: propsJSON,
            widget: widgetName,
            cellSize: size,
            colorScheme: capturedScheme,
            fontScale: capturedFontScale,
            renderBothColorSchemes: true,
            family: family,
            configJSON: configJSON
          )
        case .load:
          out = RNWidgetRuntime.loadAndRenderWithPolicy(
            widget: widgetName,
            cellSize: size,
            colorScheme: capturedScheme,
            fontScale: capturedFontScale,
            renderBothColorSchemes: true,
            family: family,
            configJSON: configJSON
          )
        }
        continuation.resume(
          returning: RNWTimelineProvider.buildTimeline(
            output: out,
            cellSize: size,
            widgetName: widgetName,
            reloadOverride: reloadOverride
          )
        )
      }
    }
  }

  private static func encodeConfig(_ dict: [String: Any]) -> String? {
    guard !dict.isEmpty,
          JSONSerialization.isValidJSONObject(dict),
          let data = try? JSONSerialization.data(withJSONObject: dict, options: [.sortedKeys]),
          let str = String(data: data, encoding: .utf8)
    else { return nil }
    return str
  }
}

/// The reusable widget View: draws the entry's pre-rendered tree through the
/// shared WidgetTreeView with the standard Button(intent:)/Link transport,
/// selects the dark-appearance tree automatically via `@Environment(\.colorScheme)`
/// when WidgetKit archives Light + Dark snapshots, adapts to iOS 18
/// `widgetRenderingMode` (Tinted / Accented / StandBy), and matches the system
/// widget background to the active tree's root color in `.fullColor`.
public struct RNWWidgetView: View {
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.widgetRenderingMode) private var widgetRenderingMode
  let entry: RNWEntry

  public init(entry: RNWEntry) {
    self.entry = entry
  }

  private var activeNodes: [WidgetNode] {
    if colorScheme == .dark, let dark = entry.darkNodes, !dark.isEmpty {
      return dark
    }
    return entry.nodes
  }

  public var body: some View {
    let nodes = activeNodes
    Group {
      if nodes.isEmpty {
        Text("Loading…")
          .font(.caption)
          .foregroundStyle(.secondary)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      } else {
        WidgetTreeView(
          nodes: nodes,
          cellSize: cellSize,
          interaction: RNWInteraction.widgetIntent,
          fontScale: entry.fontScale
        )
      }
    }
    .containerBackground(for: .widget) {
      if widgetRenderingMode == .fullColor {
        WidgetTreeView.rootBackground(nodes) ?? Color(.systemBackground)
      } else {
        // In iOS 18 Tinted/Accented Home Screen, StandBy, and Lock Screen
        // Vibrant modes, let the system tinted/frosted glass surface show through.
        Color.clear
      }
    }
  }

  private var cellSize: CGSize {
    entry.cellSize.width > 1 ? entry.cellSize : CGSize(width: 329, height: 155)
  }
}

@available(iOS 17.0, *)
public extension RNWInteraction {
  static var widgetIntent: RNWInteraction {
    RNWInteraction(
      button: { action, label in
        AnyView(
          Button(intent: RNWidgetActionIntent(name: action.name, paramsJSON: action.paramsJSON)) {
            label
          }
          .buttonStyle(.plain)
        )
      },
      link: { url, label in
        AnyView(Link(destination: url) { label })
      }
    )
  }
}
