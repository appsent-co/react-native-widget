import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif
#if canImport(WidgetKit)
  import WidgetKit
#endif

@available(iOS 17.0, *)
extension WidgetRenderContext {
  // SpringBoard can keep drawing the pressed snapshot after an intent when a
  // Text contains color emoji. Keep ordinary glyphs as text, replacing only
  // whole emoji grapheme clusters (including flags and joined sequences).
  func inlineText(_ string: String, size: CGFloat) -> (text: Text, hasImage: Bool) {
    #if canImport(UIKit)
    var result = Text(verbatim: "")
    let source = string as NSString
    var start = 0
    RNWEnumerateInlineEmoji(string, size) { range, bounds, scale in
      let font = UIFont.systemFont(ofSize: size)
      let format = UIGraphicsImageRendererFormat()
      format.scale = scale
      let glyph = source.substring(with: range)
      let image = UIGraphicsImageRenderer(size: bounds, format: format).image { _ in
        (glyph as NSString).draw(at: .zero, withAttributes: [.font: font])
      }
      guard let pixels = image.cgImage else { return }
      let icon = Image(pixels, scale: scale, label: Text(verbatim: glyph))
      result = result + Text(verbatim: source.substring(with: NSRange(location: start, length: range.location - start)))
      result = result + Text(icon.renderingMode(.original)).baselineOffset(font.descender)
      start = NSMaxRange(range)
    }
    if start == 0 { return (Text(verbatim: string), false) }
    return (result + Text(verbatim: source.substring(from: start)), true)
    #else
    return (Text(verbatim: string), false)
    #endif
  }
}
