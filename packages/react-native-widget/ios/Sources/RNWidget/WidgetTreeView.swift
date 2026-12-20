// Yoga resolves layout. SwiftUI places each child relative to its parent and
// wraps interactive views using the host's injected button and link strategies.

import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif
#if canImport(WidgetKit)
  import WidgetKit
#endif

@available(iOS 17.0, *)
public struct WidgetTreeView: View {
  #if canImport(WidgetKit)
    @Environment(\.widgetRenderingMode) private var widgetRenderingMode
  #endif
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.displayScale) private var displayScale

  private let nodes: [WidgetNode]
  private let cellSize: CGSize
  private let interaction: RNWInteraction
  private let fontScale: CGFloat

  private var isAccentedOrVibrant: Bool {
    #if canImport(WidgetKit)
      return widgetRenderingMode != .fullColor
    #else
      return false
    #endif
  }

  public init(
    nodes: [WidgetNode],
    cellSize: CGSize,
    interaction: RNWInteraction = .inert,
    fontScale: CGFloat = RNWidgetMetrics.currentFontScale()
  ) {
    self.nodes = nodes
    self.cellSize = cellSize
    self.interaction = interaction
    self.fontScale = fontScale > 0 ? fontScale : 1.0
  }

  public var body: some View {
    let renderer = WidgetRenderContext(
      rootTags: Set(nodes.map(\.tag)), interaction: interaction, fontScale: fontScale, displayScale: displayScale,
      colorScheme: colorScheme, isAccentedOrVibrant: isAccentedOrVibrant
    )
    // The synthetic Yoga root is sized to the cell, so the top-level nodes'
    // frames are already relative to (0,0) of the cell.
    ZStack(alignment: .topLeading) {
      ForEach(nodes, id: \.tag) { node in
        WidgetNodeView(node: node, context: renderer)
      }
    }
    .frame(width: cellSize.width, height: cellSize.height, alignment: .topLeading)
    // In .fullColor, fill the whole cell with the widget's own background so
    // any area the content doesn't cover matches the widget color edge-to-edge.
    // In iOS 18 Tinted/Accented/StandBy or Lock Screen Vibrant modes, keep it
    // clear so the system tinted glass surface shows through cleanly.
    .background(isAccentedOrVibrant ? Color.clear : (Self.rootBackground(nodes) ?? .clear))
    .clipped()
    .widgetURL(rootURL)
  }

  private var rootURL: URL? {
    for case .element(let e) in nodes {
      if let raw = e.props["widgetURL"]?.stringValue, let url = URL(string: raw) {
        return url
      }
    }
    return nil
  }

  /// The background color of the top-level widget container — used to fill the
  /// cell and to set the WidgetKit `.containerBackground` so the two match.
  public static func rootBackground(_ nodes: [WidgetNode]) -> Color? {
    for node in nodes {
      if case .element(let e) = node,
         let color = Style(props: e.props).color("backgroundColor") {
        return color
      }
    }
    return nil
  }
}
