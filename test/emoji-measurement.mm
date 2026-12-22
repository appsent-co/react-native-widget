// Run with bash test/emoji-measurement.sh against a booted iOS simulator.
#import <CoreText/CoreText.h>
#import <UIKit/UIKit.h>
#import "CoreTextMeasurer.h"
#include <cassert>
#include <cmath>

int main(int argc, char **argv) {
  @autoreleasepool {
    assert(argc == 2);
    NSURL *url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:argv[1]]];
    CTFontManagerRegisterFontsForURL((__bridge CFURLRef)url, kCTFontManagerScopeProcess, nullptr);
    for (float scale : {1.f, 1.35f, 2.f}) {
      for (bool custom : {false, true}) {
        UIFont *font = custom ? [UIFont fontWithName:@"Nunito-ExtraBold" size:12 * scale]
                              : [UIFont systemFontOfSize:12 * scale];
        assert(font);
        for (NSString *label in @[@"Change 🛏️ now", @"🛏️ Clean 🧹 now 🛏️", @"Room 👩🏽‍💻 🇫🇷 ok"]) {
          rnwcore::TextMeasureRequest req;
          req.fontSize = 12;
          req.fontScale = scale;
          req.numberOfLines = 1;
          req.text = label.UTF8String;
          if (custom) {
            req.textRunsJSON = R"([{"text":")" + req.text +
                R"(","style":{"fontFamily":"Nunito-ExtraBold","fontSize":12}}])";
          }
          using Mode = rnwcore::MeasureMode;
          auto measured = rnw::coreTextMeasurer().measure(req, 350, Mode::AtMost, 0, Mode::Undefined);
          NSAttributedString *text = [[NSAttributedString alloc] initWithString:label
              attributes:@{NSFontAttributeName: font}];
          CTLineRef line = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)text);
          double width = CTLineGetTypographicBounds(line, nullptr, nullptr, nullptr);
          CFRelease(line);
          assert(std::abs(measured.width - width) < 1);
        }
      }
    }
  }
}
