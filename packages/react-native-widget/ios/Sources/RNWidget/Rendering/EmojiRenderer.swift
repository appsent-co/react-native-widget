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
  func inlineText(_ string: String, size: CGFloat) -> Text {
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
}
