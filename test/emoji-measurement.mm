// Run with bash test/emoji-measurement.sh against a booted iOS simulator.
#import <UIKit/UIKit.h>
#import "CoreTextMeasurer.h"
#import "include/RNWidgetHermesHost.h"
#include <cassert>
#include <cmath>

int main() {
  @autoreleasepool {
    NSString *clusters = @"🛏️👩🏽‍💻🇫🇷";
    for (float scale : {1.f, 1.35f, 2.f}) {
      __block CGFloat width = 0;
      NSMutableArray *found = [NSMutableArray array];
      RNWEnumerateInlineEmoji([@"123" stringByAppendingString:clusters], 12 * scale,
                              ^(NSRange range, CGSize bounds, CGFloat density) {
        [found addObject:[clusters substringWithRange:NSMakeRange(range.location - 3, range.length)]];
        width += bounds.width;
      });
      assert(([found isEqual:@[@"🛏️", @"👩🏽‍💻", @"🇫🇷"]]));
      rnwcore::TextMeasureRequest req;
      req.fontSize = 12;
      req.fontScale = scale;
      req.numberOfLines = 1;
      req.text = clusters.UTF8String;
      using Mode = rnwcore::MeasureMode;
      auto measure = [&]() {
        return rnw::coreTextMeasurer().measure(req, 0, Mode::Undefined, 0, Mode::Undefined).width;
      };
      assert(std::abs(measure() - width) < 1);
      req.textRunsJSON = R"([{"text":"🛏️👩🏽‍💻","style":{"fontSize":12}},{"text":"🇫🇷","style":{"fontSize":12}}])";
      assert(std::abs(measure() - width) < 1);
    }
    RNWEnumerateInlineEmoji(clusters, 129, ^(NSRange, CGSize, CGFloat) {
      assert(false && "oversized emoji must remain text");
    });
  }
}
