// Capture WidgetKit traits before dispatch. Timelines and previews share one render path.

import AppIntents
import CoreGraphics
import SwiftUI
import WidgetKit

/// Canonical cross-platform family string matching JS `WidgetFamily`.
@available(iOS 17.0, *)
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

/// Pre-rendered content for a specific widget size and its optional dark appearance.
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

/// Timeline provider for a registered widget.
@available(iOS 17.0, *)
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
    let size = context.displaySize
    // WidgetKit may have only a dark snapshot available.
    let (light, dark) = WidgetSnapshotCache(widget: widgetName, cellSize: size).load()
    return RNWEntry(nodes: light?.nodes ?? [], cellSize: size, darkNodes: dark?.nodes)
  }

  public func getSnapshot(in context: Context, completion: @escaping (RNWEntry) -> Void) {
    snapshot(in: context, configJSON: nil, completion: completion)
  }

  public func getTimeline(in context: Context, completion: @escaping (Timeline<RNWEntry>) -> Void) {
    timeline(in: context, configJSON: nil, completion: completion)
  }

  fileprivate func snapshot(
    in context: Context,
    configJSON: String?,
    completion: @escaping (RNWEntry) -> Void
  ) {
    let request = TimelineRequest(context: context, widgetName: widgetName, configJSON: configJSON)
    let props: String
    let allowSaveLKG: Bool
    switch mode {
    case .render(let propsJSON):
      props = propsJSON
      allowSaveLKG = !context.isPreview
    case .load:
      // Gallery snapshots never fetch or replace the latest live data.
      props = "{}"
      allowSaveLKG = false
    }
    DispatchQueue.global(qos: .userInitiated).async {
      let output = request.render(mode: .render(propsJSON: props), saveLKG: allowSaveLKG)
      completion(RNWEntry(output: output, size: request.size))
    }
  }

  fileprivate func timeline(
    in context: Context,
    configJSON: String?,
    completion: @escaping (Timeline<RNWEntry>) -> Void
  ) {
    let request = TimelineRequest(context: context, widgetName: widgetName, configJSON: configJSON)
    let mode = self.mode
    let reloadOverride = self.reloadOverride
    DispatchQueue.global(qos: .userInitiated).async {
      let output = request.render(mode: mode, saveLKG: true)
      let now = Date()
      let policy: TimelineReloadPolicy
      let dates: [Date]
      if let reloadOverride {
        dates = [now]
        policy = reloadOverride.timelinePolicy(now: now)
      } else {
        #if DEBUG
        RNWidgetRuntime.log.info(
          "policy '\(request.widgetName ?? "default", privacy: .public)' -> \(String(describing: output.policy), privacy: .public)"
        )
        #endif
        dates = output.policy.entryDates(now: now)
        policy = output.policy.timelineReloadPolicy(now: now)
      }
      let entries = dates.map { RNWEntry(output: output, size: request.size, date: $0) }
      completion(Timeline(entries: entries, policy: policy))
    }
  }
}

private extension RNWEntry {
  init(output: RNWidgetRenderOutput, size: CGSize, date: Date = Date()) {
    self.init(
      date: date,
      nodes: output.nodes,
      cellSize: size,
      fontScale: output.fontScale,
      darkNodes: output.darkNodes
    )
  }
}

/// UITraitCollection.current is thread-local. Read appearance and type size on
/// the WidgetKit callback thread before rendering off the main thread.
@available(iOS 17.0, *)
private struct TimelineRequest: Sendable {
  let size: CGSize
  let family: String
  let widgetName: String?
  let configJSON: String?
  let colorScheme = RNWidgetMetrics.currentColorScheme()
  let fontScale = RNWidgetMetrics.currentFontScale()

  init(context: TimelineProviderContext, widgetName: String?, configJSON: String?) {
    size = context.displaySize
    family = RNWWidgetFamily.name(for: context.family)
    self.widgetName = widgetName
    self.configJSON = configJSON
  }

  func render(mode: RNWRenderMode, saveLKG: Bool) -> RNWidgetRenderOutput {
    switch mode {
    case .render(let propsJSON):
      return RNWidgetRuntime.renderWithPolicy(
        propsJSON: propsJSON,
        widget: widgetName,
        cellSize: size,
        colorScheme: colorScheme,
        fontScale: fontScale,
        renderBothColorSchemes: true,
        family: family,
        configJSON: configJSON,
        saveLKG: saveLKG
      )
    case .load:
      return RNWidgetRuntime.loadAndRenderWithPolicy(
        widget: widgetName,
        cellSize: size,
        colorScheme: colorScheme,
        fontScale: fontScale,
        renderBothColorSchemes: true,
        family: family,
        configJSON: configJSON,
        saveLKG: saveLKG
      )
    }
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

  private var provider: RNWTimelineProvider {
    RNWTimelineProvider(widgetName: widgetName, mode: mode, reloadOverride: reloadOverride)
  }

  public func placeholder(in context: Context) -> RNWEntry {
    // WidgetKit supplies no intent here. Older caches may contain another instance's data.
    RNWEntry(cellSize: context.displaySize)
  }

  public func snapshot(for configuration: Intent, in context: Context) async -> RNWEntry {
    let configJSON = Self.encodeConfig(configEncoder(configuration))
    return await withCheckedContinuation { continuation in
      provider.snapshot(in: context, configJSON: configJSON) { continuation.resume(returning: $0) }
    }
  }

  public func timeline(for configuration: Intent, in context: Context) async -> Timeline<RNWEntry> {
    let configJSON = Self.encodeConfig(configEncoder(configuration))
    return await withCheckedContinuation { continuation in
      provider.timeline(in: context, configJSON: configJSON) { continuation.resume(returning: $0) }
    }
  }

  private static func encodeConfig(_ dict: [String: Any]) -> String? {
    guard !dict.isEmpty, JSONSerialization.isValidJSONObject(dict) else { return nil }
    return RNWidgetStorage.serializeObject(dict)
  }
}

/// Select the pre-rendered appearance and adapt its background to WidgetKit's rendering mode.
@available(iOS 17.0, *)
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
        .id(entry.date)
        .transaction { transaction in
          transaction.animation = nil
          transaction.disablesAnimations = true
        }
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
