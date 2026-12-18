#!/usr/bin/env bash
# Run the shared native dispatcher on macOS using the Catalyst slice of Hermes.
set -euo pipefail
cd "$(dirname "$0")/.."
framework="${RNW_HERMES_XCFRAMEWORK:-$PWD/../../../../native/vendor/hermes.xcframework}/ios-arm64_x86_64-maccatalyst"
out=$(mktemp -d "${TMPDIR:-/tmp}/rnw-dispatcher.XXXXXX")
trap 'rm -rf "$out"' EXIT

target="$(uname -m)-apple-ios17.0-macabi"
export out target
find src ../vendor/yoga/yoga tests -name '*.cpp' -print0 |
  xargs -0 -P 4 -n 1 bash -ec '
    xcrun clang++ -target "$target" -std=c++20 -Iinclude -I../../../../native/vendor/include \
      -I../vendor/yoga -c "$1" -o "$out/test_${1//\//_}.o"
  ' build
xcrun clang++ -target "$target" "$out"/*.o -F "$framework" -framework hermes \
  -Wl,-rpath,"$framework" -o "$out/dispatcher"
"$out/dispatcher"
