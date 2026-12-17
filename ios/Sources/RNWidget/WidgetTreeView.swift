// Translates a serialized widget tree into a SwiftUI view hierarchy.
//
// Layout is driven by the JS-side Yoga pass: every node carries a computed
// `layout` Frame (points, relative to its parent). So the renderer is a single
// path — each container is a ZStack(.topLeading) sized to its frame, and every
// child is placed at its frame origin via `.offset`. Yoga already folded
// padding/margin/justify/align/gap into the frames, so the renderer applies only
// position, size, and visual styles.
//
// Interaction (Button/Link) is injected via `RNWInteraction` so the same
// renderer drives both the in-app demo (closures that call the Hermes host) and
// the WidgetKit extension (SwiftUI `Button(intent:)` via AppIntents).

import SwiftUI

// UIImage lives in UIKit; guard the import so the file still type-checks on
// platforms without it (the SwiftUI Image(uiImage:) path is only reachable when
// UIKit is present — see imageLeaf).
#if canImport(UIKit)
  import UIKit
#endif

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
  private let fontScale: CGFloat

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
    // The synthetic Yoga root is sized to the cell, so the top-level nodes'
    // frames are already relative to (0,0) of the cell.
    ZStack(alignment: .topLeading) {
      ForEach(nodes, id: \.tag) { node in
        placed(node)
      }
    }
    .frame(width: cellSize.width, height: cellSize.height, alignment: .topLeading)
    // Fill the whole cell with the widget's own background, so any area the
    // content doesn't cover (the root View sizes to its content, which can be
    // shorter than the cell) shows the widget color instead of flashing through
    // to white. Combined with .contentMarginsDisabled() on the widget config,
    // this is what makes the widget render edge-to-edge with no white margins.
    .background(Self.rootBackground(nodes) ?? .clear)
    .clipped()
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

  /// Place a node at its Yoga frame origin within the parent's top-leading space.
  @ViewBuilder private func placed(_ node: WidgetNode) -> some View {
    let f = node.layout ?? .zero
    build(node).offset(x: f.left, y: f.top)
  }

  private func build(_ node: WidgetNode) -> AnyView {
    switch node {
    case .text(let t):
      // A bare text node carries no style of its own (the parent <Text> does).
      return AnyView(textLeaf(t.text, style: nil, props: [:], layout: t.layout))
    case .element(let e):
      if e.type == "Text" {
        return AnyView(
          textLeaf(collectText(e), style: Style(props: e.props), props: e.props, layout: e.layout))
      }
      if e.type == "Timer" {
        return AnyView(timerLeaf(e))
      }
      if e.type == "Image" {
        return AnyView(imageLeaf(e))
      }
      return container(e)  // View, Button, Link, (Toggle), unknown
    }
  }

  /// A self-ticking clock leaf. WidgetKit re-renders `Text(timerInterval:)` /
  /// `Text(_, style:.timer)` every second on its own — no provider call, no new
  /// timeline entry, no Hermes reload. The `to` prop is a countdown target
  /// (epoch ms); `from` is a count-up origin (epoch ms).
  @ViewBuilder private func timerLeaf(_ e: ElementNode) -> some View {
    let style = Style(props: e.props)
    let font = Font.system(
      size: (style.num("fontSize") ?? 14) * fontScale,
      weight: style.fontWeight
    )
    let color = style.color("color") ?? .primary

    if let toMs = e.props["to"]?.doubleValue {
      // Countdown: now...target, counting DOWN to zero, self-updating.
      let target = Date(timeIntervalSince1970: toMs / 1000)
      Text(timerInterval: Date()...max(target, Date()), countsDown: true)
        .font(font)
        .foregroundColor(color)
        .fixedSize()
    } else if let fromMs = e.props["from"]?.doubleValue {
      // Count-up: elapsed since origin, self-updating via the .timer style.
      let origin = Date(timeIntervalSince1970: fromMs / 1000)
      Text(origin, style: .timer)
        .font(font)
        .foregroundColor(color)
        .fixedSize()
    } else {
      // No endpoint -> nothing to tick; render an empty styled leaf.
      Text("")
        .font(font)
        .foregroundColor(color)
        .fixedSize()
    }
  }

  /// A measured image leaf. Unlike a text leaf, an Image is sized to its Yoga
  /// frame (its basis size is the source display size, but style.width/height can
  /// override — either way the computed frame is the source of truth here), so we
  /// apply an explicit `.frame` rather than `.fixedSize()`.
  ///
  /// Source contract (locked, shared with Android): props.source is an object
  /// { uri, width?, height?, scale? }; the only field this painter needs is `uri`,
  /// a `data:<mime>;base64,<payload>` string for bundled assets. Remote/file uris
  /// are out of scope for now (see below).
  @ViewBuilder private func imageLeaf(_ e: ElementNode) -> some View {
    let f = e.layout ?? .zero
    let style = Style(props: e.props)
    let radius = style.num("borderRadius")
    let resizeMode = e.props["resizeMode"]?.stringValue ?? "cover"  // RN default
    let uri = e.props["source"]?.objectValue?["uri"]?.stringValue

    #if canImport(UIKit)
      // The whole UIImage-backed path is UIKit-only (UIImage). On a platform
      // without UIKit the renderer falls through to the clear box below.
      if let image = Self.decodeDataURI(uri) {
        // The base resizable image; resizeMode then decides how it fills the frame.
        let base = Image(uiImage: image).resizable()

        Group {
          switch resizeMode {
          case "contain":
            // Fit inside the frame, preserving aspect ratio (may letterbox).
            base.aspectRatio(contentMode: .fit)
          case "stretch":
            // Fill the frame exactly, ignoring aspect ratio (default .resizable()).
            base
          case "center":
            // Intrinsic size, centered — no scaling. `.resizable()` here would
            // stretch, so render the non-resizable Image instead.
            Image(uiImage: image)
          default:
            // "cover" (RN default): fill the frame, preserving aspect ratio,
            // cropping the overflow (the .clipped() below does the cropping).
            base.aspectRatio(contentMode: .fill)
          }
        }
        .frame(width: f.width, height: f.height)
        .clipped()
        .modifier(CornerRadius(radius: radius))
      } else {
        // Decode failed, or a non-data uri (remote/file) — never crash, just leave
        // a transparent box of the right size so layout is unaffected. Remote and
        // file-backed images (fetch/cache) are future work.
        Color.clear
          .frame(width: f.width, height: f.height)
      }
    #else
      // No UIKit -> no decode path; keep the frame so layout is unaffected.
      Color.clear
        .frame(width: f.width, height: f.height)
    #endif
  }

  #if canImport(UIKit)
    /// Decode a `data:<mime>;base64,<payload>` URI into a UIImage. Returns nil for
    /// a nil/empty/non-data uri or any decode failure (callers fall back to clear).
    private static func decodeDataURI(_ uri: String?) -> UIImage? {
      guard let uri,
        uri.hasPrefix("data:"),
        let commaRange = uri.range(of: "base64,")
      else { return nil }
      let payload = String(uri[commaRange.upperBound...])
      guard let data = Data(base64Encoded: payload) else { return nil }
      return UIImage(data: data)
    }
  #endif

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

  /// A measured text leaf: applies fontSize (scaled for Dynamic Type parity
  /// with CoreText measurement), fontWeight, color, textAlign, numberOfLines,
  /// ellipsizeMode, lineHeight, and stamps the Yoga width/height frame so
  /// wrapping, alignment, and truncation match layout exactly.
  @ViewBuilder private func textLeaf(
    _ s: String,
    style: Style?,
    props: [String: JSONValue],
    layout: Frame?
  ) -> some View {
    let baseSize = style?.num("fontSize") ?? 14
    let scaledSize = baseSize * fontScale
    let weight = style?.fontWeight ?? .regular
    let color = style?.color("color") ?? .primary
    let textAlign = style?.textAlignment ?? .leading
    let frameAlign = style?.textFrameAlignment ?? .topLeading
    let rawLines = props["numberOfLines"]?.doubleValue.flatMap { $0.isFinite ? Int($0) : nil }
    let lineLimit: Int? = (rawLines != nil && rawLines! > 0) ? rawLines : nil
    let rawEllipsize = props["ellipsizeMode"]?.stringValue?
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .lowercased()
    let isClip = rawEllipsize == "clip"
    let truncation = Self.truncationMode(rawEllipsize)
    let lineSpacing: CGFloat = Self.computeLineSpacing(
      scaledSize: scaledSize,
      weight: weight,
      requestedLineHeight: style?.num("lineHeight").map { $0 * fontScale }
    )

    let base = Text(s)
      .font(.system(size: scaledSize, weight: weight))
      .foregroundColor(color)
      .multilineTextAlignment(textAlign)
      .lineSpacing(lineSpacing)

    if let f = layout, f.width > 0 || f.height > 0 {
      if isClip && lineLimit == 1 {
        // Hard-clip single-line text to the Yoga frame without appending "…".
        base
          .fixedSize(horizontal: true, vertical: false)
          .frame(width: f.width, height: f.height, alignment: frameAlign)
          .clipped()
      } else {
        base
          .lineLimit(lineLimit)
          .truncationMode(truncation)
          .frame(width: f.width, height: f.height, alignment: frameAlign)
          .clipped()
      }
    } else {
      // Un-laid-out tree (e.g. a native error card): allow wrapping inside cell.
      base
        .lineLimit(lineLimit)
        .truncationMode(truncation)
        .fixedSize(horizontal: false, vertical: true)
    }
  }

  private static func truncationMode(_ raw: String?) -> Text.TruncationMode {
    switch raw?.lowercased() {
    case "head": return .head
    case "middle": return .middle
    default: return .tail
    }
  }

  private static func computeLineSpacing(
    scaledSize: CGFloat,
    weight: Font.Weight,
    requestedLineHeight: CGFloat?
  ) -> CGFloat {
    guard let lh = requestedLineHeight, lh > 0 else { return 0 }
    #if canImport(UIKit)
      let uiWeight: UIFont.Weight
      switch weight {
      case .ultraLight: uiWeight = .ultraLight
      case .thin: uiWeight = .thin
      case .light: uiWeight = .light
      case .medium: uiWeight = .medium
      case .semibold: uiWeight = .semibold
      case .bold: uiWeight = .bold
      case .heavy: uiWeight = .heavy
      case .black: uiWeight = .black
      default: uiWeight = .regular
      }
      let natural = UIFont.systemFont(ofSize: scaledSize, weight: uiWeight).lineHeight
      return max(0, lh - natural)
    #else
      return max(0, lh - scaledSize * 1.2)
    #endif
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
