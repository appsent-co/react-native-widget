// Reader over the `style` object inside a node's props. Reads the subset of RN
// styles the renderer uses (backgroundColor, color, fontSize). Values are RN
// units (points for sizes), passed straight to SwiftUI.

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
