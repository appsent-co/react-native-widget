#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
lib=packages/react-native-widget
host=$lib/ios/Sources/RNWidgetHost
out=$(mktemp -d)
trap 'rm -f "$out/check"; rmdir "$out"' EXIT
xcrun --sdk iphonesimulator clang++ -std=c++20 -fobjc-arc \
  -target "$(uname -m)-apple-ios17.0-simulator" -isysroot "$(xcrun --sdk iphonesimulator --show-sdk-path)" \
  -Iexample/node_modules/react-native/ReactCommon/jsi -I"$lib/native/host-core/include" -I"$host" "$host/CoreTextMeasurer.mm" test/emoji-measurement.mm \
  -framework Foundation -framework UIKit -framework CoreText -framework CoreGraphics -o "$out/check"
xcrun simctl spawn "${1:-booted}" "$out/check" "$PWD/example/widget/fonts/Nunito-ExtraBold.ttf"
