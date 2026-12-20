import SwiftUI

/// Strategy for wrapping interactive nodes. The renderer is otherwise inert.
public struct RNWInteraction {
  /// Wrap a Button's label, given its action descriptor.
  public var button: ((ActionDescriptor, AnyView) -> AnyView)?
  /// Wrap a Link's label, given its destination URL.
  public var link: ((URL, AnyView) -> AnyView)?

  public init(
    button: ((ActionDescriptor, AnyView) -> AnyView)? = nil,
    link: ((URL, AnyView) -> AnyView)? = nil
  ) {
    self.button = button
    self.link = link
  }

  /// No interaction — Button/Link render as plain styled boxes.
  public static let inert = RNWInteraction()

  @MainActor
  func wrap(_ content: AnyView, for e: ElementNode) -> AnyView {
    if e.type == "Button", let action = ActionDescriptor(props: e.props),
       let wrap = button {
      return wrap(action, content)
    }
    if e.type == "Link", let urlStr = e.props["url"]?.stringValue,
       let url = URL(string: urlStr), let wrap = link {
      return wrap(url, content)
    }
    return content
  }
}
