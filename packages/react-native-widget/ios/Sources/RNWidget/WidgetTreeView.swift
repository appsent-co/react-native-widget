// Yoga resolves layout. SwiftUI places each child relative to its parent and
// wraps interactive views using the host's injected button and link strategies.

import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif
#if canImport(WidgetKit)
  import WidgetKit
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
    // The synthetic Yoga root is sized to the cell, so the top-level nodes'
    // frames are already relative to (0,0) of the cell.
    ZStack(alignment: .topLeading) {
      ForEach(nodes, id: \.tag) { node in
        placed(node)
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

  /// Place a node at its Yoga frame origin within the parent's top-leading space.
  @ViewBuilder private func placed(_ node: WidgetNode, hidden: Bool = false) -> some View {
    let f = node.layout ?? .zero
    build(node, hidden: hidden).offset(x: f.left, y: f.top)
  }

  private func build(_ node: WidgetNode, hidden: Bool) -> AnyView {
    switch node {
    case .text(let t):
      // A bare text node carries no style of its own (the parent <Text> does).
      return AnyView(textLeaf(t.text, style: nil, props: [:], layout: t.layout))
    case .element(let e):
      if e.type == "Text" {
        let leaf = textLeaf(collectText(e), style: Style(props: e.props), props: e.props, layout: e.layout)
        #if canImport(UIKit)
        // WidgetKit can still export a hidden Text's original string to the
        // launcher. Decorative text needs no native text node in the snapshot.
        if hidden || e.props["accessibilityHidden"]?.boolValue == true,
           let frame = e.layout, frame.width > 0, frame.height > 0,
           frame.width * frame.height * displayScale * displayScale <= 512 * 1024 {
          let renderer = ImageRenderer(content: leaf.environment(\.colorScheme, colorScheme))
          renderer.scale = displayScale
          if let image = renderer.cgImage {
            return AnyView(Image(decorative: image, scale: displayScale).accessibilityHidden(true))
          }
        }
        #endif
        return labeled(AnyView(leaf), e)
      }
      if e.type == "Timer" {
        return labeled(AnyView(timerLeaf(e)), e)
      }
      if e.type == "Image" {
        return labeled(AnyView(imageLeaf(e)), e)
      }
      return labeled(container(e, hidden: hidden), e)  // View, Button, Link, (Toggle), unknown
    }
  }

  private func labeled(_ view: AnyView, _ element: ElementNode) -> AnyView {
    if element.props["accessibilityHidden"]?.boolValue == true {
      return AnyView(view.accessibilityHidden(true))
    }
    guard let label = element.props["accessibilityLabel"]?.stringValue else { return view }
    if element.type == "View" {
      return AnyView(view.accessibilityElement(children: .ignore).accessibilityLabel(Text(verbatim: label)))
    }
    return AnyView(view.accessibilityLabel(Text(verbatim: label)))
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
    let color = isAccentedOrVibrant ? Color.primary : (style.color("color") ?? .primary)
    let accentable = e.props["accentable"]?.boolValue == true

    Group {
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
    .modifier(AccentableModifier(accentable: accentable))
  }

  /// A measured image leaf. Supports `data:<mime>;base64,...` and sandbox /
  /// App-Group `file://...` URIs, automatically downsampling via ImageIO to the
  /// Yoga frame's pixel dimensions (capped at 1024 px) to stay well within
  /// WidgetKit's ~30 MB Jetsam memory ceiling. Adapts to iOS 18 Accented /
  /// Tinted / StandBy rendering via `.widgetAccentedRenderingMode(...)`.
  @ViewBuilder private func imageLeaf(_ e: ElementNode) -> some View {
    let f = e.layout ?? .zero
    let style = Style(props: e.props)
    let radius = style.num("borderRadius")
    let resizeMode = e.props["resizeMode"]?.stringValue ?? "cover"  // RN default
    let sourceObj = e.props["source"]?.objectValue
    let uri = sourceObj?["uri"]?.stringValue ?? e.props["source"]?.stringValue
    let sourceScale = sourceObj?["scale"]?.doubleValue.flatMap { $0.isFinite && $0 > 0 ? CGFloat($0) : nil }
    let accentable = e.props["accentable"]?.boolValue == true
    let accentedModeRaw = e.props["widgetAccentedRenderingMode"]?.stringValue

    #if canImport(UIKit)
      let scale = displayScale > 0 ? displayScale : 2.0
      let imageScale = resizeMode == "center" ? (sourceScale ?? scale) : scale
      let maxPx = max(ceil(max(f.width, f.height) * scale), 1.0)
      if let image = WidgetImageDecoder.load(
        uri: uri,
        maxPixelSize: min(maxPx, 1024.0),
        scale: imageScale
      ) {
        let base = Self.accentedImage(
          Image(uiImage: image).resizable(),
          rawMode: accentedModeRaw,
          isAccented: isAccentedOrVibrant
        )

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
            Self.accentedImage(
              Image(uiImage: image),
              rawMode: accentedModeRaw,
              isAccented: isAccentedOrVibrant
            )
          default:
            // "cover" (RN default): fill the frame, preserving aspect ratio,
            // cropping the overflow (the .clipped() below does the cropping).
            base.aspectRatio(contentMode: .fill)
          }
        }
        .frame(width: f.width, height: f.height)
        .clipped()
        .modifier(CornerRadius(radius: radius))
        .modifier(AccentableModifier(accentable: accentable))
      } else {
        // Decode failed or unauthorized file path — never crash, keep frame.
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
    /// Apply iOS 18 `widgetAccentedRenderingMode` so photos/icons remain legible
    /// in Tinted Home Screen & StandBy modes instead of becoming solid tint blocks.
    @ViewBuilder private static func accentedImage(
      _ image: Image,
      rawMode: String?,
      isAccented: Bool
    ) -> some View {
      #if canImport(WidgetKit)
        if #available(iOS 18.0, *) {
          let mode: WidgetAccentedRenderingMode? = {
            switch rawMode?.trimmingCharacters(in: .whitespacesAndNewlines) {
            case "accented": return .accented
            case "desaturated": return .desaturated
            case "accentedDesaturated": return .accentedDesaturated
            case "fullColor": return .fullColor
            default: return isAccented ? .accentedDesaturated : nil
            }
          }()
          if let mode {
            image.widgetAccentedRenderingMode(mode)
          } else {
            image
          }
        } else {
          image
        }
      #else
        image
      #endif
    }
  #endif

  /// Every container is a ZStack(.topLeading) sized to its frame; children are
  /// placed inside by their own frames. Button/Link get wrapped per `interaction`.
  private func container(_ e: ElementNode, hidden: Bool) -> AnyView {
    let style = Style(props: e.props)
    let rawBg = style.color("backgroundColor")
    // In iOS 18 Tinted/Accented/StandBy modes, convert opaque solid card fills
    // into a subtle translucent material fill so inner cards keep hierarchy
    // without turning into opaque solid-tint rectangles.
    let isRootCard = nodes.contains { $0.tag == e.tag }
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

  // SpringBoard can keep drawing the pressed snapshot after an intent when a
  // Text contains color emoji. Keep ordinary glyphs as text, replacing only
  // whole emoji grapheme clusters (including flags and joined sequences).
  private func inlineText(_ string: String, size: CGFloat) -> Text {
    #if canImport(UIKit)
    guard size.isFinite, size > 0, size <= 128,
          string.unicodeScalars.contains(where: { $0.properties.isEmojiPresentation || $0.value == 0xFE0F })
    else { return Text(verbatim: string) }

    var result = Text(verbatim: "")
    var start = string.startIndex
    let font = UIFont.systemFont(ofSize: size)
    let format = UIGraphicsImageRendererFormat()
    format.scale = displayScale
    var remainingPixels = 256 * 1024
    for index in string.indices {
      let character = string[index]
      guard character.unicodeScalars.contains(where: { $0.properties.isEmojiPresentation || $0.value == 0xFE0F }) else { continue }
      guard remainingPixels > 0 else { break }
      let glyph = String(character) as NSString
      let attributes = [NSAttributedString.Key.font: font]
      let bounds = glyph.size(withAttributes: attributes)
      guard bounds.width > 0, bounds.width < size * 3 else { continue }
      let image = UIGraphicsImageRenderer(size: bounds, format: format).image { _ in
        glyph.draw(at: .zero, withAttributes: attributes)
      }
      guard let pixels = image.cgImage else { continue }
      let icon = Image(pixels, scale: image.scale, label: Text(verbatim: String(character)))
      result = result + Text(verbatim: String(string[start..<index]))
      result = result + Text(icon.renderingMode(.original)).baselineOffset(font.descender)
      start = string.index(after: index)
      remainingPixels -= pixels.width * pixels.height
    }
    return result + Text(verbatim: String(string[start...]))
    #else
    return Text(verbatim: string)
    #endif
  }

  /// A measured text leaf: applies fontSize (scaled for Dynamic Type parity
  /// with CoreText measurement), fontWeight, color, textAlign, numberOfLines,
  /// ellipsizeMode, lineHeight, and stamps the Yoga width/height frame so
  /// wrapping, alignment, and truncation match layout exactly.
  private func decorated(_ text: Text, style: Style?) -> Text {
    switch style?.str("textDecorationLine") {
    case "line-through": return text.strikethrough()
    case "underline": return text.underline()
    case "underline line-through": return text.underline().strikethrough()
    default: return text
    }
  }

  private func richText(_ fallback: String, size: CGFloat, style: Style?, runs: JSONValue?) -> Text {
    guard case .array(let items) = runs else {
      return decorated(inlineText(fallback, size: size), style: style)
    }
    return items.reduce(Text(verbatim: "")) { result, item in
      guard let run = item.objectValue, let text = run["text"]?.stringValue else { return result }
      let style = Style(props: run)
      let size = (style.num("fontSize") ?? 14) * fontScale
      var font = Font.system(size: size, weight: style.fontWeight)
      #if canImport(UIKit)
      if let face = style.str("fontFamily"), let custom = UIFont(name: face, size: size) {
        font = Font(custom)
      }
      #endif
      let color = isAccentedOrVibrant ? Color.primary : (style.color("color") ?? .primary)
      return result + decorated(inlineText(text, size: size).font(font).foregroundColor(color), style: style)
    }
  }

  @ViewBuilder private func textLeaf(
    _ s: String,
    style: Style?,
    props: [String: JSONValue],
    layout: Frame?
  ) -> some View {
    let baseSize = style?.num("fontSize") ?? 14
    let scaledSize = baseSize * fontScale
    let weight = style?.fontWeight ?? .regular
    let color = isAccentedOrVibrant ? Color.primary : (style?.color("color") ?? .primary)
    let accentable = props["accentable"]?.boolValue == true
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
      face: style?.str("fontFamily"),
      requestedLineHeight: style?.num("lineHeight").map { $0 * fontScale }
    )

    let base = richText(s, size: scaledSize, style: style, runs: props["textRuns"])
      .font(.system(size: scaledSize, weight: weight))
      .foregroundColor(color)
      .multilineTextAlignment(textAlign)
      .lineSpacing(lineSpacing)
      .modifier(AccentableModifier(accentable: accentable))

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
    face: String?,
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
      let natural = face.flatMap { UIFont(name: $0, size: scaledSize)?.lineHeight } ?? UIFont.systemFont(ofSize: scaledSize, weight: uiWeight).lineHeight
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

/// Opt a view into iOS WidgetKit's accent group (Tinted Home Screen / StandBy)
/// when `accentable={true}` is set on the JS element.
@available(iOS 17.0, *)
private struct AccentableModifier: ViewModifier {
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
