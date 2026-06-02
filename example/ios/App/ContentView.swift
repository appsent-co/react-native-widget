import SwiftUI

/// Renders the widget at a representative `systemMedium` cell size, with a live
/// "+1" button wired through the one-shot Hermes action loop (tap → invoke →
/// persist → re-render). This mirrors what the WidgetKit extension does, but in a
/// normal app so it runs directly on the simulator.
struct ContentView: View {
  /// Representative medium-widget cell (points). The Yoga pass lays the tree out
  /// for exactly this size, just like the extension's TimelineProvider.
  private let cell = CGSize(width: 329, height: 155)

  /// Bumped after every action so the tree re-renders against fresh storage.
  @State private var renderToken = 0

  var body: some View {
    VStack(spacing: 18) {
      VStack(spacing: 4) {
        Text("react-native-widget").font(.headline)
        Text("iOS proof of concept")
          .font(.subheadline).foregroundStyle(.secondary)
      }

      Text("The same widget.bundle.js as Android, run headlessly by Hermes, laid out by Yoga (JSI), rendered to SwiftUI.")
        .font(.caption)
        .foregroundStyle(.secondary)
        .multilineTextAlignment(.center)
        .padding(.horizontal)

      widgetCard
        .frame(width: cell.width, height: cell.height)
        .clipShape(RoundedRectangle(cornerRadius: 22))
        .overlay(RoundedRectangle(cornerRadius: 22).strokeBorder(.quaternary))
        .shadow(color: .black.opacity(0.15), radius: 10, y: 4)

      Button("Reset count") {
        RNWidgetStorage.clear()
        renderToken += 1
      }
      .buttonStyle(.bordered)

      Spacer()
    }
    .padding(.top, 40)
  }

  /// Re-runs the headless render whenever `renderToken` changes (the `.id`
  /// forces a fresh subtree so the new storage value is read).
  private var widgetCard: some View {
    let result = RNWidgetRuntime.render(
      propsJSON: #"{"greeting":"Hello from React 👋 (iOS)"}"#,
      cellSize: cell
    )
    return WidgetTreeView(nodes: result.nodes, cellSize: cell, interaction: appInteraction)
      .id(renderToken)
  }

  /// In-app interaction: a SwiftUI Button whose tap runs the action through the
  /// one-shot Hermes host and re-renders. (The extension uses Button(intent:)
  /// instead — same descriptor, different transport.)
  private var appInteraction: RNWInteraction {
    RNWInteraction(
      button: { action, label in
        AnyView(
          Button {
            _ = RNWidgetRuntime.invoke(name: action.name, paramsJSON: action.paramsJSON)
            renderToken += 1
          } label: {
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
