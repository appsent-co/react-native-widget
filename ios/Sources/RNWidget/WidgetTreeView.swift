// Translates a serialized widget tree into a SwiftUI view hierarchy — the iOS
// sibling of android/.../WidgetRenderer.kt.
//
// Layout is driven by the JS-side Yoga pass (src/layout): every node carries a
// computed `layout` Frame (points, relative to its parent). So the renderer is a
// single path — each container is a ZStack(.topLeading) (the analogue of
// Android's FrameLayout) sized to its frame, and every child is *placed* at its
// frame origin via `.offset` (the analogue of Android's left/top margins). Yoga
// already folded padding/margin/justify/align/gap into the frames, so the
// renderer applies only position, size, and visual styles.
//
// Interaction (Button/Link) is injected via `RNWInteraction` so the exact same
// renderer drives both the in-app demo (closures that call the Hermes host) and
// the WidgetKit extension (SwiftUI `Button(intent:)` via AppIntents).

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
}

public struct WidgetTreeView: View {
  private let nodes: [WidgetNode]
  private let cellSize: CGSize
  private let interaction: RNWInteraction

  public init(nodes: [WidgetNode], cellSize: CGSize, interaction: RNWInteraction = .inert) {
    self.nodes = nodes
    self.cellSize = cellSize
    self.interaction = interaction
  }

  public var body: some View {
    // The synthetic Yoga root is sized to the cell, so the top-level nodes'
    // frames are already relative to (0,0) of the cell.
    ZStack(alignment: .topLeading) {
      ForEach(nodes, id: \.tag) { node in
        placed(node)
      }
    }
    .frame(width: cellSize.width, height: cellSize.height, alignment: .topLeading)
    .clipped()
  }

  /// Place a node at its Yoga frame origin within the parent's top-leading space
  /// (mirrors WidgetRenderer.applyFrame: left/top margin within the FrameLayout).
  @ViewBuilder private func placed(_ node: WidgetNode) -> some View {
    let f = node.layout ?? .zero
    build(node).offset(x: f.left, y: f.top)
  }

  private func build(_ node: WidgetNode) -> AnyView {
    switch node {
    case .text(let t):
      // A bare text node carries no style of its own (the parent <Text> does).
      return AnyView(textLeaf(t.text, style: nil))
    case .element(let e):
      if e.type == "Text" {
        return AnyView(textLeaf(collectText(e), style: Style(props: e.props)))
      }
      return container(e)  // View, Button, Link, (Toggle), unknown
    }
  }

  /// Every container is a ZStack(.topLeading) sized to its frame; children are
  /// placed inside by their own frames. Button/Link get wrapped per `interaction`.
  private func container(_ e: ElementNode) -> AnyView {
    let style = Style(props: e.props)
    let bg = style.color("backgroundColor") ?? .clear
    let radius = style.num("borderRadius")

    let inner = ZStack(alignment: .topLeading) {
      ForEach(e.children, id: \.tag) { child in
        placed(child)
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
      )
    } else {
      content = AnyView(
        inner
          .padding(8)
          .background(bg)
          .modifier(CornerRadius(radius: radius))
      )
    }

    if e.type == "Button", let action = ActionDescriptor(props: e.props),
       let wrap = interaction.button {
      return wrap(action, AnyView(content))
    }
    if e.type == "Link", let urlStr = e.props["url"]?.stringValue,
       let url = URL(string: urlStr), let wrap = interaction.link {
      return wrap(url, AnyView(content))
    }
    return AnyView(content)
  }

  /// A measured text leaf. Mirrors WidgetRenderer.buildText: only color +
  /// fontSize, and (like Android keeping wrap_content) it sizes to its content
  /// so a rough JS width estimate never clips it.
  private func textLeaf(_ s: String, style: Style?) -> some View {
    Text(s)
      .font(.system(size: style?.num("fontSize") ?? 14))
      .foregroundColor(style?.color("color") ?? .primary)
      .fixedSize()
  }

  private func collectText(_ e: ElementNode) -> String {
    var out = ""
    for child in e.children {
      switch child {
      case .text(let t): out += t.text
      case .element(let el): out += collectText(el)  // nested <Text>
      }
    }
    return out
  }
}

/// Optional rounded corners (RN `borderRadius`), applied only when present.
private struct CornerRadius: ViewModifier {
  let radius: CGFloat?
  func body(content: Content) -> some View {
    if let r = radius, r > 0 {
      content.clipShape(RoundedRectangle(cornerRadius: r))
    } else {
      content
    }
  }
}
