import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif
#if canImport(WidgetKit)
  import WidgetKit
#endif

@available(iOS 17.0, *)
extension WidgetRenderContext {
  /// A measured image leaf. Supports `data:<mime>;base64,...` and sandbox /
  /// App-Group `file://...` URIs, automatically downsampling via ImageIO to the
  /// Yoga frame's pixel dimensions (capped at 1024 px) to stay well within
  /// WidgetKit's ~30 MB Jetsam memory ceiling. Adapts to iOS 18 Accented /
  /// Tinted / StandBy rendering via `.widgetAccentedRenderingMode(...)`.
  @ViewBuilder func imageLeaf(_ e: ElementNode) -> some View {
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
}
