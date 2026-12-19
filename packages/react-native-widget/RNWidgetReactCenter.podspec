# CocoaPods spec for the APP-ONLY `ReactWidgetCenter` push TurboModule.
#
# This is split out from the RNWidget pod on purpose: it depends on React-Core,
# and React-Core must stay OUT of the ~30MB WidgetKit extension. The host RN app
# opts into this pod (the config plugin adds it to the app's Podfile); the widget
# extension links only `RNWidget` (the React-free renderer) via its pods.rb. A
# subspec can't achieve this — CocoaPods shares one RNWidget build between the app
# and the extension and would fall back to the common (React-free) subset.
#
# It carries only ReactWidgetCenterModule.{swift,mm} (the RN binding). The actual
# logic lives in the React-free `ReactWidgetCenterEngine` in the RNWidget pod, which
# the Swift class reaches via `import RNWidget`.
require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name             = "RNWidgetReactCenter"
  s.version          = package["version"]
  s.summary          = "App-side ReactWidgetCenter push TurboModule for @appsent-co/react-native-widget."
  s.description      = <<-DESC
    The host-app-only `ReactWidgetCenter` TurboModule: a host RN app calls it to push
    fresh state into a home-screen widget and trigger an OS re-render. Wraps the
    React-free ReactWidgetCenterEngine in the RNWidget pod. Depends on React-Core, so
    it is kept out of the widget extension (which links only RNWidget).
  DESC
  s.homepage         = "https://appsent.com"
  s.license          = { :type => "MIT" }
  s.author           = { "Appsent" => "maxence@appsent.com" }
  s.source           = { :git => "https://github.com/appsent-co/react-native-widget.git", :tag => "v#{s.version}" }

  s.platforms        = { :ios => "15.1" }
  s.swift_version    = "5.0"
  s.requires_arc     = true

  # Just the RN binding. `import RNWidget` (the dependency below) gives it the engine.
  s.source_files     = "ios/Sources/RNWidget/ReactWidgetCenterModule.{swift,mm}"

  s.dependency "RNWidget"
  s.dependency "React-Core"

  s.pod_target_xcconfig = {
    "CLANG_ENABLE_OBJC_ARC" => "YES",
    "DEFINES_MODULE"        => "YES",
  }
  s.user_target_xcconfig = {
    "OTHER_LDFLAGS" => "-ObjC",
  }
end
