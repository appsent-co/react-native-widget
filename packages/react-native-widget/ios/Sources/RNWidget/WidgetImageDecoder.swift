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
    if uri.hasPrefix("file://") {
      let parsedURL: URL?
      if let url = URL(string: uri), url.isFileURL {
        parsedURL = url
      } else {
        // Support unencoded spaces in local `file:///...` paths.
        let rawPath = String(uri.dropFirst("file://".count))
        parsedURL = rawPath.hasPrefix("/") ? URL(fileURLWithPath: rawPath) : nil
      }
      guard let url = parsedURL,
            let safeURL = validatedLocalFileURL(url),
            let source = CGImageSourceCreateWithURL(safeURL as CFURL, options as CFDictionary)
      else { return nil }
      return createThumbnail(from: source, maxPixelSize: maxPixelSize, scale: scale)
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
      if let url = FileManager.default.urls(for: dir, in: .userDomainMask).first {
        allowedRoots.append(url.standardizedFileURL.resolvingSymlinksInPath().path)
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
