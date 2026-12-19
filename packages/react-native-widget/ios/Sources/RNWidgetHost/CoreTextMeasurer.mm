#import "CoreTextMeasurer.h"
#import <Foundation/Foundation.h>
#import <CoreText/CoreText.h>
#import <TargetConditionals.h>
#if TARGET_OS_IPHONE
#import <UIKit/UIKit.h>
#endif

#include <algorithm>
#include <cmath>

namespace {
#if TARGET_OS_IPHONE
UIFontWeight parseFontWeight(const std::string &raw) {
  std::string weight;
  weight.reserve(raw.size());
  for (unsigned char c : raw) {
    if (c == ' ' || c == '\t' || c == '\r' || c == '\n') continue;
    weight.push_back(static_cast<char>(c >= 'A' && c <= 'Z' ? (c - 'A' + 'a') : c));
  }
  if (weight == "100" || weight == "ultralight") return UIFontWeightUltraLight;
  if (weight == "200" || weight == "thin") return UIFontWeightThin;
  if (weight == "300" || weight == "light") return UIFontWeightLight;
  if (weight == "500" || weight == "medium") return UIFontWeightMedium;
  if (weight == "600" || weight == "semibold") return UIFontWeightSemibold;
  if (weight == "700" || weight == "bold") return UIFontWeightBold;
  if (weight == "800" || weight == "heavy") return UIFontWeightHeavy;
  if (weight == "900" || weight == "black") return UIFontWeightBlack;
  return UIFontWeightRegular;
}
#endif

struct CoreTextMeasurer final : rnwcore::TextMeasurer {
  rnwcore::MeasuredSize measure(const rnwcore::TextMeasureRequest &req,
                                float width, rnwcore::MeasureMode widthMode,
                                float height,
                                rnwcore::MeasureMode heightMode) override {
    @autoreleasepool {
      const CGFloat scale =
          (std::isfinite(req.fontScale) && req.fontScale > 0.0f)
              ? static_cast<CGFloat>(req.fontScale)
              : 1.0;
      const CGFloat baseFontSize =
          (std::isfinite(req.fontSize) && req.fontSize > 0.0f)
              ? static_cast<CGFloat>(req.fontSize)
              : 14.0;
      const CGFloat scaledFontSize = baseFontSize * scale;

#if TARGET_OS_IPHONE
      UIFont *uiFont = [UIFont systemFontOfSize:scaledFontSize
                                         weight:parseFontWeight(req.fontWeight)];
      const CGFloat defaultLineH = uiFont.lineHeight;
#else
      CTFontRef ctFont = CTFontCreateUIFontForLanguage(
          kCTFontUIFontSystem, scaledFontSize, NULL);
      const CGFloat defaultLineH =
          CTFontGetAscent(ctFont) + CTFontGetDescent(ctFont) + CTFontGetLeading(ctFont);
#endif

      const CGFloat scaledLineH =
          (std::isfinite(req.lineHeight) && req.lineHeight > 0.0f)
              ? static_cast<CGFloat>(req.lineHeight) * scale
              : 0.0;

      auto clampAxis = [](CGFloat measured, float constraint,
                          rnwcore::MeasureMode mode) -> float {
        CGFloat v = std::ceil(measured);
        if (mode == rnwcore::MeasureMode::Exactly && std::isfinite(constraint)) {
          return constraint;
        }
        if (mode == rnwcore::MeasureMode::AtMost && std::isfinite(constraint)) {
          return static_cast<float>(std::min<CGFloat>(v, constraint));
        }
        return static_cast<float>(v);
      };

      if (req.text.empty()) {
#if !TARGET_OS_IPHONE
        if (ctFont) CFRelease(ctFont);
#endif
        const CGFloat emptyH = scaledLineH > 0.0 ? scaledLineH : defaultLineH;
        return rnwcore::MeasuredSize{
            clampAxis(0.0, width, widthMode),
            clampAxis(emptyH, height, heightMode),
        };
      }

      NSString *nsText = [[NSString alloc] initWithBytes:req.text.data()
                                                  length:req.text.size()
                                                encoding:NSUTF8StringEncoding];
      if (nsText == nil) nsText = @"";

      NSMutableDictionary<NSAttributedStringKey, id> *attrs =
          [NSMutableDictionary dictionaryWithCapacity:2];
#if TARGET_OS_IPHONE
      attrs[NSFontAttributeName] = uiFont;
      if (scaledLineH > 0.0) {
        NSMutableParagraphStyle *ps = [[NSMutableParagraphStyle alloc] init];
        ps.minimumLineHeight = scaledLineH;
        ps.maximumLineHeight = scaledLineH;
        attrs[NSParagraphStyleAttributeName] = ps;
      }
#else
      attrs[(__bridge NSAttributedStringKey)kCTFontAttributeName] =
          (__bridge id)ctFont;
#endif

      NSMutableAttributedString *attrStr =
          [[NSMutableAttributedString alloc] initWithString:nsText attributes:attrs];
#if TARGET_OS_IPHONE
      if (!req.textRunsJSON.empty()) {
        NSData *data = [NSData dataWithBytes:req.textRunsJSON.data() length:req.textRunsJSON.size()];
        NSArray *runs = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
        NSUInteger offset = 0;
        for (NSDictionary *run in runs) {
          NSString *text = run[@"text"];
          NSDictionary *style = run[@"style"];
          CGFloat size = [style[@"fontSize"] doubleValue] * scale;
          if (size <= 0) size = scaledFontSize;
          NSString *face = style[@"fontFamily"];
          NSString *weight = [style[@"fontWeight"] description] ?: @"";
          UIFont *font = face.length ? [UIFont fontWithName:face size:size] : nil;
          if (!font) font = [UIFont systemFontOfSize:size weight:parseFontWeight(weight.UTF8String)];
          if (offset + text.length > nsText.length) break;
          [attrStr addAttribute:NSFontAttributeName value:font range:NSMakeRange(offset, text.length)];
          offset += text.length;
        }
      }
#endif
      CTFramesetterRef framesetter = CTFramesetterCreateWithAttributedString(
          (__bridge CFAttributedStringRef)attrStr);
#if !TARGET_OS_IPHONE
      if (ctFont) CFRelease(ctFont);
#endif
      if (!framesetter) {
        return rnwcore::MeasuredSize{0.0f, 0.0f};
      }

      const CGFloat maxW =
          (widthMode == rnwcore::MeasureMode::Undefined || !std::isfinite(width) ||
           width < 0.0f)
              ? CGFLOAT_MAX
              : static_cast<CGFloat>(width);
      const CGFloat maxH =
          (heightMode == rnwcore::MeasureMode::Undefined ||
           !std::isfinite(height) || height < 0.0f)
              ? CGFLOAT_MAX
              : static_cast<CGFloat>(height);

      CGSize suggested = CGSizeZero;
      if (req.numberOfLines > 0) {
        const CGFloat boxW = (maxW < 1e6) ? maxW : 1e6;
        CGPathRef path = CGPathCreateWithRect(CGRectMake(0, 0, boxW, 1e6), NULL);
        CTFrameRef frame =
            CTFramesetterCreateFrame(framesetter, CFRangeMake(0, 0), path, NULL);
        CFArrayRef lines = frame ? CTFrameGetLines(frame) : NULL;
        CFIndex lineCount = lines ? CFArrayGetCount(lines) : 0;
        if (lineCount > req.numberOfLines) {
          CTLineRef lastLine =
              (CTLineRef)CFArrayGetValueAtIndex(lines, req.numberOfLines - 1);
          CFRange lastRange = CTLineGetStringRange(lastLine);
          CFIndex fitLen = lastRange.location + lastRange.length;
          CFRange fitRange = CFRangeMake(0, fitLen);
          suggested = CTFramesetterSuggestFrameSizeWithConstraints(
              framesetter, fitRange, NULL, CGSizeMake(maxW, maxH), NULL);
          // If truncation occurred because the line wrapped at maxW (not an
          // explicit newline), preserve the full available width so SwiftUI's
          // Text(.lineLimit) has room to draw up to the ellipsis rather than
          // truncating early at the previous word boundary.
          if (maxW < 1e6 && fitLen > 0 &&
              static_cast<NSUInteger>(fitLen) <= nsText.length) {
            unichar lastCh = [nsText characterAtIndex:(NSUInteger)(fitLen - 1)];
            BOOL explicitBreak = (lastCh == '\n' || lastCh == '\r');
            if (!explicitBreak &&
                static_cast<NSUInteger>(fitLen) < nsText.length) {
              unichar nextCh = [nsText characterAtIndex:(NSUInteger)fitLen];
              explicitBreak = (nextCh == '\n' || nextCh == '\r');
            }
            if (!explicitBreak) {
              suggested.width = std::max(suggested.width, maxW);
            }
          }
        } else {
          suggested = CTFramesetterSuggestFrameSizeWithConstraints(
              framesetter, CFRangeMake(0, 0), NULL, CGSizeMake(maxW, maxH), NULL);
        }
        if (frame) CFRelease(frame);
        if (path) CGPathRelease(path);
      } else {
        suggested = CTFramesetterSuggestFrameSizeWithConstraints(
            framesetter, CFRangeMake(0, 0), NULL, CGSizeMake(maxW, maxH), NULL);
      }
      CFRelease(framesetter);

      return rnwcore::MeasuredSize{
          clampAxis(suggested.width, width, widthMode),
          clampAxis(suggested.height, height, heightMode),
      };
    }
  }
};
}  // namespace

rnwcore::TextMeasurer &rnw::coreTextMeasurer() {
  static CoreTextMeasurer measurer;
  return measurer;
}
