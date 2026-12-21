import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif
#if canImport(WidgetKit)
  import WidgetKit
#endif

@available(iOS 17.0, *)
extension WidgetRenderContext {
  @ViewBuilder func renderText(_ e: ElementNode, hidden: Bool) -> some View {
    let fallback = plainText(e)
    let leaf = textLeaf(fallback, style: Style(props: e.props), props: e.props, layout: e.layout)
    #if canImport(UIKit)
    if let image = decorativeImage(leaf, element: e, hidden: hidden) {
      Image(decorative: image, scale: displayScale).accessibilityHidden(true)
    } else {
      leaf.modifier(WidgetAccessibility(element: e))
    }
    #else
    leaf.modifier(WidgetAccessibility(element: e))
    #endif
  }

  #if canImport(UIKit)
  // WidgetKit may export a hidden Text's string to the launcher. Only rasterize
  // decorative leaves within the existing pixel budget.
  private func decorativeImage(_ leaf: some View, element: ElementNode, hidden: Bool) -> CGImage? {
    guard hidden || element.props["accessibilityHidden"]?.boolValue == true,
          let frame = element.layout, frame.width > 0, frame.height > 0,
          frame.width * frame.height * displayScale * displayScale <= 512 * 1024 else { return nil }
    let renderer = ImageRenderer(content: leaf.environment(\.colorScheme, colorScheme))
    renderer.scale = displayScale
    return renderer.cgImage
  }
  #endif

  private func decorated(_ text: Text, style: Style?) -> Text {
    switch style?.str("textDecorationLine") {
    case "line-through": return text.strikethrough()
    case "underline": return text.underline()
    case "underline line-through": return text.underline().strikethrough()
    default: return text
    }
  }

  private func richText(_ fallback: String, size: CGFloat, style: Style?, runs: JSONValue?) -> (text: Text, hasImage: Bool) {
    guard case .array(let items) = runs else {
      let leaf = inlineText(fallback, size: size)
      return (decorated(leaf.text, style: style), leaf.hasImage)
    }
    var hasImage = false
    let content = items.reduce(Text(verbatim: "")) { result, item in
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
      let leaf = inlineText(text, size: size)
      hasImage = hasImage || leaf.hasImage
      return result + decorated(leaf.text.font(font).foregroundColor(color), style: style)
    }
    return (content, hasImage)
  }

  /// A measured text leaf: applies fontSize (scaled for Dynamic Type parity
  /// with CoreText measurement), fontWeight, color, textAlign, numberOfLines,
  /// ellipsizeMode, lineHeight, and stamps the Yoga width/height frame so
  /// wrapping, alignment, and truncation match layout exactly.
  @ViewBuilder func textLeaf(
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
    let truncation = TextLayoutManager.truncationMode(rawEllipsize)
    let lineSpacing: CGFloat = TextLayoutManager.computeLineSpacing(
      scaledSize: scaledSize,
      weight: weight,
      face: style?.str("fontFamily"),
      requestedLineHeight: style?.num("lineHeight").map { $0 * fontScale }
    )

    let content = richText(s, size: scaledSize, style: style, runs: props["textRuns"])
    let base = content.text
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
          // Let SwiftUI wrap inline images before applying the measured frame.
          .fixedSize(horizontal: false, vertical: content.hasImage && lineLimit != 1)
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

  private func plainText(_ element: ElementNode) -> String {
    if case .array = element.props["textRuns"] { return "" }
    return collectText(element)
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
