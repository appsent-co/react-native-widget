import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif
#if canImport(WidgetKit)
  import WidgetKit
#endif

@available(iOS 17.0, *)
extension WidgetRenderContext {
  /// Every container is a ZStack(.topLeading) sized to its frame; children are
  /// placed inside by their own frames. Button/Link get wrapped per `interaction`.
  func container(_ e: ElementNode, hidden: Bool) -> AnyView {
    let style = Style(props: e.props)
    let rawBg = style.color("backgroundColor")
    // In iOS 18 Tinted/Accented/StandBy modes, convert opaque solid card fills
    // into a subtle translucent material fill so inner cards keep hierarchy
    // without turning into opaque solid-tint rectangles.
    let isRootCard = rootTags.contains(e.tag)
    let bg: Color
    if isAccentedOrVibrant {
      if isRootCard || rawBg == nil {
        bg = .clear
      } else {
        bg = Color.primary.opacity(0.12)
      }
    } else {
      bg = rawBg ?? .clear
    }
    let radius = style.num("borderRadius")
    let accentable = e.props["accentable"]?.boolValue == true

    let hideChildren = hidden || e.props["accessibilityHidden"]?.boolValue == true ||
      (e.type == "View" && e.props["accessibilityLabel"]?.stringValue != nil)
    let inner = ZStack(alignment: .topLeading) {
      ForEach(e.children, id: \.tag) { child in
        placed(child, hidden: hideChildren)
      }
    }

    // Size to the Yoga frame when one is present (the normal path); otherwise
    // size to content so an un-laid-out tree (e.g. a native error card built
    // without the engine) still draws instead of collapsing to 0x0.
    let content: AnyView
    if let f = e.layout {
      content = AnyView(
        inner
          .frame(width: f.width, height: f.height, alignment: .topLeading)
          .background(bg)
          .modifier(CornerRadius(radius: radius))
          .modifier(AccentableModifier(accentable: accentable))
      )
    } else {
      content = AnyView(
        inner
          .padding(8)
          .background(bg)
          .modifier(CornerRadius(radius: radius))
          .modifier(AccentableModifier(accentable: accentable))
      )
    }

    return interaction.wrap(content, for: e)
  }
}
