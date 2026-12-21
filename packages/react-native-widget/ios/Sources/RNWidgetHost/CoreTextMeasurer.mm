#import "CoreTextMeasurer.h"
#import <Foundation/Foundation.h>
#import <CoreText/CoreText.h>
#import <TargetConditionals.h>
#if TARGET_OS_IPHONE
#import <UIKit/UIKit.h>
#import "include/RNWidgetHermesHost.h"
#endif

#include <algorithm>
#include <cmath>

#if TARGET_OS_IPHONE
void RNWEnumerateInlineEmoji(NSString *text, CGFloat size,
                             void (^visit)(NSRange, CGSize, CGFloat)) {
  if (!std::isfinite(size) || size <= 0 || size > 128) return;
  static NSRegularExpression *emoji;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    emoji = [NSRegularExpression regularExpressionWithPattern:@"[\\p{Emoji_Presentation}\\uFE0F]"
                                                      options:0 error:nil];
  });
  NSRange all = NSMakeRange(0, text.length);
  if (![emoji firstMatchInString:text options:0 range:all]) return;
  NSDictionary *attrs = @{NSFontAttributeName: [UIFont systemFontOfSize:size]};
  CGFloat scale = [UIGraphicsImageRendererFormat defaultFormat].scale;
  __block NSInteger budget = 256 * 1024;
  [text enumerateSubstringsInRange:all options:NSStringEnumerationByComposedCharacterSequences
                        usingBlock:^(NSString *glyph, NSRange range, NSRange, BOOL *stop) {
    if (![emoji firstMatchInString:text options:0 range:range]) return;
    CGSize bounds = [glyph sizeWithAttributes:attrs];
    if (bounds.width <= 0 || bounds.width >= size * 3) return;
    CGFloat w = ceil(bounds.width * scale), h = ceil(bounds.height * scale);
    visit(range, CGSizeMake(w / scale, h / scale), scale);
    budget -= (NSInteger)(w * h);
    *stop = budget <= 0;
  }];
}
#endif

namespace {
#if TARGET_OS_IPHONE
// CoreText must see a single attachment for each image SwiftUI embeds.
// Track the UTF-16 units collapsed within this run as we replace clusters.
struct EmojiMetrics {
  CGFloat width, ascent, descent;
};

void applyEmojiMetrics(NSMutableAttributedString *line, NSString *run, NSUInteger offset, CGFloat size) {
  __block NSUInteger removed = 0;
  RNWEnumerateInlineEmoji(run, size, ^(NSRange range, CGSize bounds, CGFloat) {
    range.location = offset + range.location - removed;
    CGFloat descent = -[UIFont systemFontOfSize:size].descender;
    CTRunDelegateCallbacks callbacks = {
        kCTRunDelegateCurrentVersion,
        [](void *p) { delete static_cast<EmojiMetrics *>(p); },
        [](void *p) { return static_cast<EmojiMetrics *>(p)->ascent; },
        [](void *p) { return static_cast<EmojiMetrics *>(p)->descent; },
        [](void *p) { return static_cast<EmojiMetrics *>(p)->width; }};
    // SwiftUI spaces consecutive lines using the full image height and the
    // font descent, plus the downward baseline offset applied to the image.
    auto *metrics = new EmojiMetrics{bounds.width, bounds.height, 2 * descent};
    CTRunDelegateRef delegate = CTRunDelegateCreate(&callbacks, metrics);
    if (!delegate) {
      delete metrics;
      return;
    }
    [line replaceCharactersInRange:range withString:@"\uFFFC"];
    [line addAttribute:(__bridge NSString *)kCTRunDelegateAttributeName
                 value:(__bridge id)delegate range:NSMakeRange(range.location, 1)];
    CFRelease(delegate);
    removed += range.length - 1;
  });
}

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
          if (offset + text.length > attrStr.length) break;
          [attrStr addAttribute:NSFontAttributeName value:font range:NSMakeRange(offset, text.length)];
          NSUInteger before = attrStr.length;
          applyEmojiMetrics(attrStr, text, offset, size);
          offset += text.length - (before - attrStr.length);
        }
      } else {
        applyEmojiMetrics(attrStr, nsText, 0, scaledFontSize);
      }
      nsText = attrStr.string;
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
