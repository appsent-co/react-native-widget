import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

enum TextLayoutManager {
  static func truncationMode(_ raw: String?) -> Text.TruncationMode {
    switch raw?.lowercased() {
    case "head": return .head
    case "middle": return .middle
    default: return .tail
    }
  }

  static func computeLineSpacing(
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
}
