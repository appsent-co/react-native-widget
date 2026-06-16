// Reusable WidgetKit glue: consumers declare a widget with its registered name
// instead of re-inlining the Hermes boot, the entry, and the reload policy.
//
// A consumer's Widget body becomes:
//
//     StaticConfiguration(kind: kind,
//       provider: RNWTimelineProvider(widgetName: "weather", mode: .load, reload: .after(minutes: 30))) {
//       entry in RNWWidgetView(entry: entry)
//     }
//
// The provider boots the one-shot Hermes host (via RNWidgetRuntime) to produce a
// pre-rendered tree for the entry, and sets the reload policy. RNWWidgetView then
// draws entry.nodes through the shared WidgetTreeView with Button(intent:)/Link
// interaction. getTimeline reads the widget's declarative RefreshPolicy via
// RNWidgetRuntime.readPolicy (-> __RNW_WIDGET_POLICY) and maps it to a
// TimelineReloadPolicy. A consumer may instead pin an explicit reload via
// `reloadOverride:`; when nil (the default) the JS-declared policy drives the
// cadence, so it lives in the bundle's registerWidget call.

import CoreGraphics
import SwiftUI
import WidgetKit

/// The timeline entry every RNWidget carries: a pre-rendered tree (the Hermes
/// boot + Yoga pass already ran in getTimeline, off the View body, which must
/// stay synchronous) plus the cell size that tree was laid out for.
public struct RNWEntry: TimelineEntry {
  public let date: Date
  public let nodes: [WidgetNode]
  public let cellSize: CGSize

  public init(date: Date = Date(), nodes: [WidgetNode] = [], cellSize: CGSize = .zero) {
    self.date = date
    self.nodes = nodes
    self.cellSize = cellSize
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
/// RefreshPolicy. An escape hatch; when a provider's `reloadOverride` is nil
/// (the default) the widget's declarative RefreshPolicy (read via
/// `__RNW_WIDGET_POLICY`) drives the cadence instead.
public enum RNWReload: Sendable {
  /// Never auto-refresh; re-renders are driven by action reloads.
  case never
  /// Best-effort refresh `minutes` from now.
  case after(minutes: Double)
  /// Refresh when the last entry's date passes.
  case atEnd

  func timelinePolicy(now: Date) -> TimelineReloadPolicy {
    switch self {
    case .never: return .never
    case .after(let minutes): return .after(now.addingTimeInterval(minutes * 60))
    case .atEnd: return .atEnd
    }
  }
}

/// A reusable TimelineProvider driven by a widget NAME (so one provider type
/// serves every registered widget). It boots Hermes via RNWidgetRuntime to build
/// the entry's [WidgetNode] tree and applies the chosen reload policy.
public struct RNWTimelineProvider: TimelineProvider {
  /// The registered widget name (matches a `registerWidget` in the JS bundle).
  /// `nil` renders the default/only registered widget.
  public let widgetName: String?
  public let mode: RNWRenderMode
  /// An optional hardcoded reload. When nil (the default) the widget's declarative
  /// RefreshPolicy (read via `__RNW_WIDGET_POLICY`) drives the cadence; set it to
  /// pin a reload regardless of what the bundle declared.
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
    // No Hermes boot in a placeholder: an empty tree → RNWWidgetView's
    // placeholder branch (the gallery/loading card).
    RNWEntry(date: Date(), nodes: [], cellSize: context.displaySize)
  }

  public func getSnapshot(in context: Context, completion: @escaping (RNWEntry) -> Void) {
    // The gallery preview. The static path can render synchronously; the load
    // path must not hit the network for a snapshot, so it shows the placeholder.
    let size = context.displaySize
    switch mode {
    case .render(let propsJSON):
      let result = RNWidgetRuntime.render(propsJSON: propsJSON, widget: widgetName, cellSize: size)
      completion(RNWEntry(date: Date(), nodes: result.nodes, cellSize: size))
    case .load:
      completion(RNWEntry(date: Date(), nodes: [], cellSize: size))
    }
  }

  public func getTimeline(in context: Context, completion: @escaping (Timeline<RNWEntry>) -> Void) {
    let size = context.displaySize
    switch mode {
    case .render(let propsJSON):
      // Synchronous registered-widget render. Reading the policy boots Hermes too,
      // so still do this off the main thread to keep the (synchronous) View body
      // free and to serialize the two boots behind the host semaphore.
      DispatchQueue.global(qos: .userInitiated).async {
        let result = RNWidgetRuntime.render(propsJSON: propsJSON, widget: widgetName, cellSize: size)
        completion(buildTimeline(nodes: result.nodes, cellSize: size))
      }
    case .load:
      // loadAndRender blocks on the network round-trip via the pump, so run it
      // off the main thread; the host's process semaphore serializes the boot.
      DispatchQueue.global(qos: .userInitiated).async {
        let result = RNWidgetRuntime.loadAndRender(widget: widgetName, cellSize: size)
        completion(buildTimeline(nodes: result.nodes, cellSize: size))
      }
    }
  }

  /// Build the WidgetKit Timeline from a freshly produced render. When no explicit
  /// `reloadOverride` is set, read the widget's declarative RefreshPolicy via
  /// `__RNW_WIDGET_POLICY` and map it to the TimelineReloadPolicy and entry dates.
  /// `atDates` lays one entry per declared date (all carrying the same
  /// just-rendered tree); every other kind lays a single entry at `now`.
  private func buildTimeline(nodes: [WidgetNode], cellSize: CGSize) -> Timeline<RNWEntry> {
    let now = Date()
    if let override = reloadOverride {
      // Pinned reload: single entry.
      let entry = RNWEntry(date: now, nodes: nodes, cellSize: cellSize)
      return Timeline(entries: [entry], policy: override.timelinePolicy(now: now))
    }
    let policy = RNWidgetRuntime.readPolicy(widget: widgetName)
    RNWidgetRuntime.log.info(
      "policy '\(widgetName ?? "default", privacy: .public)' -> \(String(describing: policy), privacy: .public)")
    let dates = policy.entryDates(now: now)
    let entries = dates.map { RNWEntry(date: $0, nodes: nodes, cellSize: cellSize) }
    let reloadPolicy = policy.timelineReloadPolicy(now: now)
    RNWidgetRuntime.log.info(
      "mapped TimelineReloadPolicy=\(String(describing: reloadPolicy), privacy: .public) entries=\(entries.count)")
    return Timeline(entries: entries, policy: reloadPolicy)
  }
}

/// The reusable widget View: draws the entry's pre-rendered tree through the
/// shared WidgetTreeView with the standard Button(intent:)/Link transport, and
/// matches the system widget background to the tree's own root color. Consumers
/// pass this straight into their `StaticConfiguration` content closure.
public struct RNWWidgetView: View {
  let entry: RNWEntry

  public init(entry: RNWEntry) {
    self.entry = entry
  }

  public var body: some View {
    Group {
      if entry.nodes.isEmpty {
        // Pre-fetch / gallery preview (the .load path's placeholder).
        Text("Loading…")
          .font(.caption)
          .foregroundStyle(.white)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      } else {
        WidgetTreeView(
          nodes: entry.nodes,
          cellSize: cellSize,
          interaction: RNWInteraction.widgetIntent
        )
      }
    }
    // iOS 17+ insets widget content (~16pt), showing the container background as
    // a white margin. Match it to the tree's own root color so the (disabled)
    // content-margin area never flashes white.
    .containerBackground(for: .widget) {
      WidgetTreeView.rootBackground(entry.nodes) ?? .black
    }
  }

  /// The cell the tree was laid out for. Fall back to a typical medium cell if
  /// the entry never recorded one (e.g. a default-constructed placeholder).
  private var cellSize: CGSize {
    entry.cellSize.width > 1 ? entry.cellSize : CGSize(width: 329, height: 155)
  }
}

@available(iOS 17.0, *)
public extension RNWInteraction {
  /// The standard WidgetKit interaction: a tap runs in THIS extension process
  /// via AppIntents (Button(intent:) → RNWidgetActionIntent), the analogue of
  /// the Android broadcast PendingIntent. Links open their destination URL.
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
