# CocoaPods spec for the iOS runtime of @appsent-co/react-native-widget.
# Vendors the platform-neutral C++ host-core (native/host-core), the ObjC++ Hermes
# shim + SwiftUI renderer (ios/Sources), and the vendored Yoga C++ source
# (native/vendor/yoga). Hermes + JSI come from React Native's pods.
require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name             = "RNWidget"
  s.version          = package["version"]
  s.summary          = "React -> native home-screen widgets (Hermes + Yoga + WidgetKit)."
  s.description      = <<-DESC
    iOS runtime for @appsent-co/react-native-widget: boots a one-shot Hermes
    runtime, runs the shared widget.bundle.js, lays out with Yoga (JSI), and
    renders SwiftUI/WidgetKit. Compiles the same platform-neutral C++ host-core
    that the Android library compiles.
  DESC
  s.homepage         = "https://appsent.com"
  s.license          = { :type => "MIT" }
  s.author           = { "Appsent" => "maxence@appsent.com" }
  s.source           = { :git => "https://github.com/appsent-co/react-native-widget.git", :tag => "v#{s.version}" }

  s.platforms        = { :ios => "17.0" }
  s.swift_version    = "5.0"

  s.preserve_paths   = [
    "native/host-core/**/*",
    "native/vendor/yoga/**/*",
  ]
  s.requires_arc     = true

  # C++20 / ObjC++, libc++, and the header search paths the host-core + yoga
  # sources need (<yoga/Yoga.h>, "rnwcore/...", the ObjC++ facade). <jsi/jsi.h> and
  # <hermes/...> come from the React-jsi / hermes-engine pod headers (Core subspec).
  # Inherited by both subspecs.
  s.pod_target_xcconfig = {
    "CLANG_CXX_LANGUAGE_STANDARD" => "c++20",
    "CLANG_CXX_LIBRARY"           => "libc++",
    "CLANG_ENABLE_OBJC_ARC"       => "YES",
    "DEFINES_MODULE"              => "YES",
    "HEADER_SEARCH_PATHS"         => [
      '"$(PODS_TARGET_SRCROOT)/native/vendor/yoga"',
      '"$(PODS_TARGET_SRCROOT)/native/host-core/include"',
      '"$(PODS_TARGET_SRCROOT)/ios/Sources/RNWidgetHost/include"',
    ].join(" "),
  }
  s.user_target_xcconfig = {
    "OTHER_LDFLAGS" => "-ObjC",
  }

  # The React-free widget RENDERER — used by BOTH the host app and the widget
  # extension. Boots a one-shot jsi::Runtime on the host's Hermes, runs
  # widget.bundle.js, lays out with Yoga (JSI), renders SwiftUI/WidgetKit.
  #
  # Hermes + JSI are REUSED from React Native (hermes-engine + React-jsi), exactly
  # like the Android library reuses hermes-android/react-android — we do NOT vendor
  # our own Hermes (a second copy collides on the `dev.hermesengine.*` bundle id at
  # install time). The host-core touches only Hermes' PUBLIC API (makeHermesRuntime
  # + ::hermes::vm::RuntimeConfig/GCConfig) and <jsi/jsi.h>, both provided by these
  # pods. (A non-RN host / lean-VM production build vendors hermesvmlean.xcframework
  # instead — see example.old/ios/project.yml, which compiles the sources directly.)
  #
  # The app-only `ReactWidgetCenter` push TurboModule (ReactWidgetCenterModule.*) is
  # NOT here — it needs React-Core, which must stay out of the ~30MB extension. It
  # ships as a SEPARATE pod, `RNWidgetReactCenter` (RNWidgetReactCenter.podspec),
  # that depends on React-Core + this pod; the host app opts into it, the widget does
  # not. A subspec can't do this: CocoaPods shares one RNWidget build between the app
  # and the extension and would fall back to the common (React-free) subset.
  s.source_files = [
    "ios/Sources/**/*.{h,m,mm,swift}",
    "native/host-core/src/**/*.{cpp,h}",
    "native/host-core/include/**/*.h",
    "native/vendor/yoga/**/*.{cpp,h}",
  ]
  s.exclude_files = "ios/Sources/RNWidget/ReactWidgetCenterModule.{swift,mm}"
  s.public_header_files = "ios/Sources/RNWidgetHost/include/*.h"
  s.dependency "hermes-engine"
  s.dependency "React-jsi"
end
