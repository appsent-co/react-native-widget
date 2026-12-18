// Reader over the `style` object inside a node's props. Reads the subset of RN
// styles the renderer uses (backgroundColor, color, fontSize, fontWeight,
// textAlign, lineHeight, borderRadius). Values are RN units (points for sizes),
// passed straight to SwiftUI.

import SwiftUI

public struct Style {
  private let style: [String: JSONValue]

  public init(props: [String: JSONValue]) {
    self.style = props["style"]?.objectValue ?? [:]
  }

  public func num(_ key: String) -> CGFloat? {
    style[key]?.doubleValue.map { CGFloat($0) }
  }

  public func str(_ key: String) -> String? {
    style[key]?.stringValue
  }

  /// RN `fontWeight` ("100".."900", "normal", "bold", etc.) mapped to SwiftUI
  /// `Font.Weight`. Accepts both string and numeric JSON values.
  public var fontWeight: Font.Weight {
    let raw: String?
    if let s = style["fontWeight"]?.stringValue {
      raw = s.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    } else if let n = style["fontWeight"]?.doubleValue, n.isFinite {
      raw = String(Int(n))
    } else {
      raw = nil
    }
    switch raw {
    case "100", "ultralight": return .ultraLight
    case "200", "thin": return .thin
    case "300", "light": return .light
    case "500", "medium": return .medium
    case "600", "semibold": return .semibold
    case "700", "bold": return .bold
    case "800", "heavy": return .heavy
    case "900", "black": return .black
    default: return .regular
    }
  }

  /// RN `textAlign` ("left" | "center" | "right" | "justify" | "auto") mapped
  /// to SwiftUI `TextAlignment` (for multi-line alignment inside `Text`).
  public var textAlignment: TextAlignment {
    switch str("textAlign")?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
    case "center": return .center
    case "right": return .trailing
    default: return .leading
    }
  }

  /// Companion horizontal `Alignment` for `.frame(width:height:alignment:)` so
  /// single-line text also honors `textAlign` inside its Yoga box.
  public var textFrameAlignment: Alignment {
    switch str("textAlign")?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
    case "center": return .top
    case "right": return .topTrailing
    default: return .topLeading
    }
  }

  /// Read a color style key. Colors are resolved in JS: every input (hex, named,
  /// shorthand) is normalised to the canonical `rgba(r,g,b,a)` form (r/g/b ints
  /// 0-255, a float 0-1) before crossing to native, so this side reads only that
  /// form and has no hex/named parser. Always produces an sRGB Color (no SwiftUI
  /// adaptive system colors) so iOS and Android agree byte-for-byte. Returns nil
  /// if the value is absent or not the canonical form.
  public func color(_ key: String) -> Color? {
    guard let raw = str(key) else { return nil }
    return Style.parseRgba(raw)
  }

  /// Parse the canonical `rgba(r,g,b,a)` form to an sRGB SwiftUI Color.
  public static func parseRgba(_ raw: String) -> Color? {
    let s = raw.trimmingCharacters(in: .whitespaces)
    guard s.hasPrefix("rgba("), s.hasSuffix(")") else { return nil }
    let inner = s.dropFirst("rgba(".count).dropLast()
    let parts = inner.split(separator: ",", omittingEmptySubsequences: false)
    guard parts.count == 4 else { return nil }
    let nums = parts.map { $0.trimmingCharacters(in: .whitespaces) }
    guard
      let r = Int(nums[0]),
      let g = Int(nums[1]),
      let b = Int(nums[2]),
      let a = Double(nums[3])
    else { return nil }
    return Color(
      .sRGB,
      red: Double(min(max(r, 0), 255)) / 255,
      green: Double(min(max(g, 0), 255)) / 255,
      blue: Double(min(max(b, 0), 255)) / 255,
      opacity: min(max(a, 0), 1)
    )
  }
}
