#if canImport(UIKit)
import ImageIO
import UIKit

/// Bound decoding to the Yoga frame to keep the widget extension within its memory limit.
enum WidgetImageDecoder {
  private static let maxImageFileBytes: Int = 10 * 1024 * 1024  // 10 MB compressed cap

  static func load(
    uri: String?,
    maxPixelSize: CGFloat,
    scale: CGFloat
  ) -> UIImage? {
    guard let uri = uri?.trimmingCharacters(in: .whitespacesAndNewlines), !uri.isEmpty else {
      return nil
    }
    let options: [CFString: Any] = [kCGImageSourceShouldCache: false]
    if uri.hasPrefix("data:") {
      guard let commaRange = uri.range(of: "base64,") else { return nil }
      let payload = String(uri[commaRange.upperBound...])
      guard let data = Data(base64Encoded: payload) else { return nil }
      let source = CGImageSourceCreateWithData(data as CFData, options as CFDictionary)
      return source.flatMap { createThumbnail(from: $0, maxPixelSize: maxPixelSize, scale: scale) }
        ?? UIImage(data: data, scale: scale)
    }
    let parsedURL: URL?
    if uri.hasPrefix(WidgetAssets.prefix) {
      let name = String(uri.dropFirst(WidgetAssets.prefix.count))
      parsedURL = try? WidgetAssets.resolve(name)
    } else if uri.hasPrefix("file://") {
      if let url = URL(string: uri), url.isFileURL {
        parsedURL = url
      } else {
        // Support unencoded spaces in local `file:///...` paths.
        let rawPath = String(uri.dropFirst("file://".count))
        parsedURL = rawPath.hasPrefix("/") ? URL(fileURLWithPath: rawPath) : nil
      }
    } else {
      return nil
    }
    guard let url = parsedURL,
          let safeURL = validatedLocalFileURL(url),
          let source = CGImageSourceCreateWithURL(safeURL as CFURL, options as CFDictionary)
    else { return nil }
    return createThumbnail(from: source, maxPixelSize: maxPixelSize, scale: scale)
  }

  /// Ensure a `file://` URL resides within this app/extension's sandbox,
  /// App Group container, or bundle, and stays below `maxImageFileBytes`.
  private static func validatedLocalFileURL(_ url: URL) -> URL? {
    WidgetAssets.validatedFile(url, maxBytes: maxImageFileBytes)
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
}
#endif
