// Thin reader over the `style` object inside a node's props — the iOS sibling of
// android/.../Style.kt. Reads the RN style subset the renderer cares about for
// the PoC (backgroundColor, color, fontSize). Values are RN units (points for
// sizes), passed straight to SwiftUI.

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

  public func color(_ key: String) -> Color? {
    guard let raw = str(key) else { return nil }
    return Style.parseColor(raw)
  }

  /// Parse a CSS-ish color string: #RGB, #RRGGBB, #RRGGBBAA (RN order). Mirrors
  /// the subset of Android's Color.parseColor the widgets actually use.
  public static func parseColor(_ raw: String) -> Color? {
    var s = raw.trimmingCharacters(in: .whitespaces)
    guard s.hasPrefix("#") else { return namedColor(s) }
    s.removeFirst()

    func expand(_ str: String) -> String {
      // #RGB -> #RRGGBB
      str.map { "\($0)\($0)" }.joined()
    }
    if s.count == 3 { s = expand(s) }

    guard let value = UInt64(s, radix: 16) else { return nil }
    let r, g, b, a: Double
    switch s.count {
    case 6:
      r = Double((value >> 16) & 0xFF) / 255
      g = Double((value >> 8) & 0xFF) / 255
      b = Double(value & 0xFF) / 255
      a = 1
    case 8:  // #RRGGBBAA (React Native convention)
      r = Double((value >> 24) & 0xFF) / 255
      g = Double((value >> 16) & 0xFF) / 255
      b = Double((value >> 8) & 0xFF) / 255
      a = Double(value & 0xFF) / 255
    default:
      return nil
    }
    return Color(.sRGB, red: r, green: g, blue: b, opacity: a)
  }

  private static func namedColor(_ name: String) -> Color? {
    switch name.lowercased() {
    case "white": return .white
    case "black": return .black
    case "red": return .red
    case "green": return .green
    case "blue": return .blue
    case "gray", "grey": return .gray
    case "clear", "transparent": return .clear
    default: return nil
    }
  }
}
