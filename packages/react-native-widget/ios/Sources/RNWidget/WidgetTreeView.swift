// Translates a serialized widget tree into a SwiftUI view hierarchy.
//
// Layout is driven by the JS-side Yoga pass: every node carries a computed
// `layout` Frame (points, relative to its parent). So the renderer is a single
// path — each container is a ZStack(.topLeading) sized to its frame, and every
// child is placed at its frame origin via `.offset`. Yoga already folded
// padding/margin/justify/align/gap into the frames, so the renderer applies only
// position, size, and visual styles.
//
// Interaction (Button/Link) is injected via `RNWInteraction` so the same
// renderer drives both the in-app demo (closures that call the Hermes host) and
// the WidgetKit extension (SwiftUI `Button(intent:)` via AppIntents).

import SwiftUI

// UIImage + ImageIO live on Apple UI platforms; WidgetKit supplies
// `@Environment(\.widgetRenderingMode)` / `.widgetAccentable` / iOS 18
// `.widgetAccentedRenderingMode`. Guard imports so this file stays portable.
#if canImport(UIKit)
  import ImageIO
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

public struct WidgetTreeView: View {
  #if canImport(WidgetKit)
    @Environment(\.widgetRenderingMode) private var widgetRenderingMode
  #endif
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
  @ViewBuilder private func placed(_ node: WidgetNode) -> some View {
    let f = node.layout ?? .zero
    build(node).offset(x: f.left, y: f.top)
  }

  private func build(_ node: WidgetNode) -> AnyView {
    switch node {
    case .text(let t):
      // A bare text node carries no style of its own (the parent <Text> does).
      return AnyView(textLeaf(t.text, style: nil, props: [:], layout: t.layout))
    case .element(let e):
      if e.type == "Text" {
        return AnyView(
          textLeaf(collectText(e), style: Style(props: e.props), props: e.props, layout: e.layout))
      }
      if e.type == "Timer" {
        return AnyView(timerLeaf(e))
      }
      if e.type == "Image" {
        return AnyView(imageLeaf(e))
      }
      return container(e)  // View, Button, Link, (Toggle), unknown
    }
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
      if let image = Self.loadDownsampledImage(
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
    private static let maxImageFileBytes: Int = 10 * 1024 * 1024  // 10 MB compressed cap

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

    /// Decode and downsample a `data:<mime>;base64,<payload>` or sandbox /
    /// App-Group `file://...` image via ImageIO so large assets are never
    /// decompressed at full resolution in the ~30 MB extension process.
    private static func loadDownsampledImage(
      uri: String?,
      maxPixelSize: CGFloat,
      scale: CGFloat
    ) -> UIImage? {
      guard let uri = uri?.trimmingCharacters(in: .whitespacesAndNewlines), !uri.isEmpty else {
        return nil
      }
      if uri.hasPrefix("data:") {
        guard let commaRange = uri.range(of: "base64,") else { return nil }
        let payload = String(uri[commaRange.upperBound...])
        guard let data = Data(base64Encoded: payload) else { return nil }
        return downsampleImageData(data, maxPixelSize: maxPixelSize, scale: scale)
      }
      if uri.hasPrefix("file://") {
        let parsedURL: URL?
        if let u = URL(string: uri), u.isFileURL {
          parsedURL = u
        } else {
          // Support unencoded spaces in local `file:///...` paths.
          let rawPath = String(uri.dropFirst("file://".count))
          parsedURL = rawPath.hasPrefix("/") ? URL(fileURLWithPath: rawPath) : nil
        }
        guard let url = parsedURL, let safeURL = validatedLocalFileURL(url) else { return nil }
        return downsampleImageFile(safeURL, maxPixelSize: maxPixelSize, scale: scale)
      }
      return nil
    }

    /// Ensure a `file://` URL resides within this app/extension's sandbox,
    /// App Group container, or bundle, and stays below `maxImageFileBytes`.
    private static func validatedLocalFileURL(_ url: URL) -> URL? {
      let resolved = url.standardizedFileURL.resolvingSymlinksInPath()
      let path = resolved.path
      var allowedRoots: [String] = []
      if let groupURL = FileManager.default.containerURL(
        forSecurityApplicationGroupIdentifier: RNWidgetStorage.appGroup
      ) {
        allowedRoots.append(groupURL.standardizedFileURL.resolvingSymlinksInPath().path)
      }
      allowedRoots.append(Bundle.main.bundleURL.standardizedFileURL.resolvingSymlinksInPath().path)
      allowedRoots.append(
        FileManager.default.temporaryDirectory.standardizedFileURL.resolvingSymlinksInPath().path
      )
      for dir in [FileManager.SearchPathDirectory.cachesDirectory, .documentDirectory] {
        if let u = FileManager.default.urls(for: dir, in: .userDomainMask).first {
          allowedRoots.append(u.standardizedFileURL.resolvingSymlinksInPath().path)
        }
      }
      let permitted = allowedRoots.contains { root in
        let prefix = root.hasSuffix("/") ? root : root + "/"
        return path.hasPrefix(prefix)
      }
      guard permitted else { return nil }
      if let attrs = try? FileManager.default.attributesOfItem(atPath: path),
         let size = attrs[.size] as? NSNumber,
         size.intValue > maxImageFileBytes {
        return nil
      }
      return resolved
    }

    private static func downsampleImageData(
      _ data: Data,
      maxPixelSize: CGFloat,
      scale: CGFloat
    ) -> UIImage? {
      let options: [CFString: Any] = [kCGImageSourceShouldCache: false]
      guard let source = CGImageSourceCreateWithData(data as CFData, options as CFDictionary) else {
        return UIImage(data: data, scale: scale)
      }
      return createThumbnail(from: source, maxPixelSize: maxPixelSize, scale: scale)
        ?? UIImage(data: data, scale: scale)
    }

    private static func downsampleImageFile(
      _ url: URL,
      maxPixelSize: CGFloat,
      scale: CGFloat
    ) -> UIImage? {
      let options: [CFString: Any] = [kCGImageSourceShouldCache: false]
      guard let source = CGImageSourceCreateWithURL(url as CFURL, options as CFDictionary) else {
        return nil
      }
      return createThumbnail(from: source, maxPixelSize: maxPixelSize, scale: scale)
    }

    private static func createThumbnail(
      from source: CGImageSource,
      maxPixelSize: CGFloat,
      scale: CGFloat
    ) -> UIImage? {
      let clampedMax = max(Int(ceil(maxPixelSize)), 1)
      let thumbOpts: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceShouldCacheImmediately: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: clampedMax,
      ]
      guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbOpts as CFDictionary)
      else { return nil }
      return UIImage(cgImage: cgImage, scale: scale > 0 ? scale : 1.0, orientation: .up)
    }
  #endif

  /// Every container is a ZStack(.topLeading) sized to its frame; children are
  /// placed inside by their own frames. Button/Link get wrapped per `interaction`.
  private func container(_ e: ElementNode) -> AnyView {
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

    let inner = ZStack(alignment: .topLeading) {
      ForEach(e.children, id: \.tag) { child in
        placed(child)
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

  /// A measured text leaf: applies fontSize (scaled for Dynamic Type parity
  /// with CoreText measurement), fontWeight, color, textAlign, numberOfLines,
  /// ellipsizeMode, lineHeight, and stamps the Yoga width/height frame so
  /// wrapping, alignment, and truncation match layout exactly.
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
      requestedLineHeight: style?.num("lineHeight").map { $0 * fontScale }
    )

    let base = Text(s)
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
      let natural = UIFont.systemFont(ofSize: scaledSize, weight: uiWeight).lineHeight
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
