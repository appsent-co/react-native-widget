import AppIntents
import SwiftUI

/// Strategy for wrapping interactive nodes. The renderer is otherwise inert.
public struct RNWInteraction {
  /// Wrap a Button's label, given its action descriptor.
  public var button: ((ActionDescriptor, AnyView) -> AnyView)? {
    didSet { usesNativeButton = false }
  }
  /// Wrap a Link's label, given its destination URL.
  public var link: ((URL, AnyView) -> AnyView)? {
    didSet { usesNativeLink = false }
  }

  private var usesNativeButton = false
  private var usesNativeLink = false

  public init(
    button: ((ActionDescriptor, AnyView) -> AnyView)? = nil,
    link: ((URL, AnyView) -> AnyView)? = nil
  ) {
    self.button = button
    self.link = link
  }

  /// No interaction — Button/Link render as plain styled boxes.
  public static let inert = RNWInteraction()
}

@available(iOS 17.0, *)
extension RNWInteraction {
  // Keep the public closure API for hosts that supply or invoke a custom
  // wrapper. The built-in widget path keeps the label's concrete type.
  public static var widgetIntent: RNWInteraction {
    var strategy = RNWInteraction(
      button: { action, label in AnyView(intentButton(action, label)) },
      link: { url, label in AnyView(Link(destination: url) { label }) }
    )
    strategy.usesNativeButton = true
    strategy.usesNativeLink = true
    return strategy
  }

  private static func intentButton(_ action: ActionDescriptor, _ label: some View) -> some View {
    Button(intent: RNWidgetActionIntent(name: action.name, paramsJSON: action.paramsJSON)) {
      label
    }
    .buttonStyle(.plain)
  }

  @MainActor @ViewBuilder
  func wrap(_ content: some View, for e: ElementNode) -> some View {
    if e.type == "Button", let action = ActionDescriptor(props: e.props), let button {
      if usesNativeButton {
        Self.intentButton(action, content)
      } else {
        button(action, AnyView(content))
      }
    } else if e.type == "Link", let raw = e.props["url"]?.stringValue,
              let url = URL(string: raw), let link {
      if usesNativeLink {
        Link(destination: url) { content }
      } else {
        link(url, AnyView(content))
      }
    } else {
      content
    }
  }
}
