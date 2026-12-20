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
}

/// A concrete View terminates the recursive generic type at each ForEach.
@available(iOS 17.0, *)
struct WidgetNodeView: View {
  let node: WidgetNode
  let context: WidgetRenderContext
  var hidden = false

  var body: some View {
    let frame = node.layout ?? .zero
    component.offset(x: frame.left, y: frame.top)
  }

  @ViewBuilder private var component: some View {
    switch RenderNode(node) {
    case .raw(let t):
      context.textLeaf(t.text, style: nil, props: [:], layout: t.layout)
    case .text(let e):
      context.renderText(e, hidden: hidden)
    case .timer(let e):
      context.timerLeaf(e).modifier(WidgetAccessibility(element: e))
    case .image(let e):
      context.imageLeaf(e).modifier(WidgetAccessibility(element: e))
    case .box(let e):
      context.container(e, hidden: hidden).modifier(WidgetAccessibility(element: e))
    }
  }
}

struct WidgetAccessibility: ViewModifier {
  let element: ElementNode

  func body(content: Content) -> some View {
    if element.props["accessibilityHidden"]?.boolValue == true {
      content.accessibilityHidden(true)
    } else if let label = element.props["accessibilityLabel"]?.stringValue {
      if element.type == "View" {
        content.accessibilityElement(children: .ignore).accessibilityLabel(Text(verbatim: label))
      } else {
        content.accessibilityLabel(Text(verbatim: label))
      }
    } else {
      content
    }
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
