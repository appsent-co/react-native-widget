import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif
#if canImport(WidgetKit)
  import WidgetKit
#endif

@available(iOS 17.0, *)
extension WidgetRenderContext {
  /// A self-ticking clock leaf. WidgetKit re-renders `Text(timerInterval:)` /
  /// `Text(_, style:.timer)` every second on its own — no provider call, no new
  /// timeline entry, no Hermes reload. The `to` prop is a countdown target
  /// (epoch ms); `from` is a count-up origin (epoch ms).
  @ViewBuilder func timerLeaf(_ e: ElementNode) -> some View {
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
}
