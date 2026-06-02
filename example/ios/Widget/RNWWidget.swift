// The actual WidgetKit home-screen widget — the iOS sibling of the Android
// AppWidgetProvider pipe. The TimelineProvider boots the one-shot Hermes host to
// render the SAME widget.bundle.js (with Yoga frames) and stows the serialized
// tree in the entry; the widget view rebuilds it as SwiftUI. Interaction uses
// Button(intent:) (iOS 17+), which runs RNWidgetActionIntent in this extension
// process — invoke → persist storage → reload → the count ticks up on screen.

import SwiftUI
import WidgetKit

@main
struct RNWWidgetBundle: WidgetBundle {
  var body: some Widget {
    RNWExampleWidget()
  }
}

struct RNWEntry: TimelineEntry {
  let date: Date
  let treeJSON: String
  let cell: CGSize
}

struct RNWProvider: TimelineProvider {
  // Representative medium cell; the Yoga pass lays the tree out for this size.
  private let cell = CGSize(width: 329, height: 155)

  func placeholder(in context: Context) -> RNWEntry { makeEntry() }

  func getSnapshot(in context: Context, completion: @escaping (RNWEntry) -> Void) {
    completion(makeEntry())
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<RNWEntry>) -> Void) {
    // One entry, never auto-refresh: re-renders are driven by action reloads.
    completion(Timeline(entries: [makeEntry()], policy: .never))
  }

  private func makeEntry() -> RNWEntry {
    let result = RNWidgetRuntime.render(
      propsJSON: #"{"greeting":"Hello from React 👋"}"#,
      cellSize: cell
    )
    return RNWEntry(date: Date(), treeJSON: result.json, cell: cell)
  }
}

struct RNWWidgetView: View {
  let entry: RNWEntry

  var body: some View {
    WidgetTreeView(
      nodes: WidgetTree.parse(entry.treeJSON),
      cellSize: entry.cell,
      interaction: widgetInteraction
    )
  }

  /// Widget interaction: Button(intent:) so a tap runs in this extension process
  /// via AppIntents (the analogue of the Android broadcast PendingIntent).
  private var widgetInteraction: RNWInteraction {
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

struct RNWExampleWidget: Widget {
  let kind = "RNWExampleWidget"

  var body: some WidgetConfiguration {
    StaticConfiguration(kind: kind, provider: RNWProvider()) { entry in
      RNWWidgetView(entry: entry)
        .containerBackground(.fill.tertiary, for: .widget)
    }
    .configurationDisplayName("RN Widget")
    .description("A React-rendered home-screen widget (Hermes + Yoga + SwiftUI).")
    .supportedFamilies([.systemMedium])
  }
}
