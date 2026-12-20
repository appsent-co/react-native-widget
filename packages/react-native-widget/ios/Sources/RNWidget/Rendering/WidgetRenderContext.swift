import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif
#if canImport(WidgetKit)
  import WidgetKit
#endif

/// Captured once per SwiftUI body evaluation. Descendants share the same
/// host interaction strategy and environment, including rasterized text.
@available(iOS 17.0, *)
@MainActor
struct WidgetRenderContext {
  let rootTags: Set<Int>
  let interaction: RNWInteraction
  let fontScale: CGFloat
  let displayScale: CGFloat
  let colorScheme: ColorScheme
  let isAccentedOrVibrant: Bool

  /// Place a node at its Yoga frame origin within the parent's top-leading space.
  @ViewBuilder func placed(_ node: WidgetNode, hidden: Bool = false) -> some View {
    let f = node.layout ?? .zero
    build(node, hidden: hidden).offset(x: f.left, y: f.top)
  }

  private func build(_ node: WidgetNode, hidden: Bool) -> AnyView {
    switch node {
    case .text(let t):
      // A bare text node carries no style of its own (the parent <Text> does).
      return AnyView(textLeaf(t.text, style: nil, props: [:], layout: t.layout))
    case .element(let e):
      if e.type == "Text" { return renderText(e, hidden: hidden) }
      if e.type == "Timer" {
        return labeled(AnyView(timerLeaf(e)), e)
      }
      if e.type == "Image" {
        return labeled(AnyView(imageLeaf(e)), e)
      }
      return labeled(container(e, hidden: hidden), e)  // View, Button, Link, (Toggle), unknown
    }
  }

  func labeled(_ view: AnyView, _ element: ElementNode) -> AnyView {
    if element.props["accessibilityHidden"]?.boolValue == true {
      return AnyView(view.accessibilityHidden(true))
    }
    guard let label = element.props["accessibilityLabel"]?.stringValue else { return view }
    if element.type == "View" {
      return AnyView(view.accessibilityElement(children: .ignore).accessibilityLabel(Text(verbatim: label)))
    }
    return AnyView(view.accessibilityLabel(Text(verbatim: label)))
  }
}

/// Optional rounded corners (RN `borderRadius`), applied only when present.
struct CornerRadius: ViewModifier {
  let radius: CGFloat?
  func body(content: Content) -> some View {
    if let r = radius, r > 0 {
      content.clipShape(RoundedRectangle(cornerRadius: r))
    } else {
      content
    }
  }
}

/// Opt a view into iOS WidgetKit's accent group (Tinted Home Screen / StandBy)
/// when `accentable={true}` is set on the JS element.
@available(iOS 17.0, *)
struct AccentableModifier: ViewModifier {
  let accentable: Bool
  func body(content: Content) -> some View {
    #if canImport(WidgetKit)
      if accentable {
        content.widgetAccentable(true)
      } else {
        content
      }
    #else
      content
    #endif
  }
}
