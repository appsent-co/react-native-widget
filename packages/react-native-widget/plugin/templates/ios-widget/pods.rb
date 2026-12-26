# Attaches the @appsent-co/react-native-widget iOS runtime (pod name `RNWidget`)
# to this WidgetKit extension target. `@bacons/apple-targets` evals this file
# inside `target '<widget dir>' do … end`, so the pod brings the renderer
# sources, the vendored Hermes xcframework (embedded), the host-core / Yoga C++,
# and `OTHER_LDFLAGS = -ObjC` to the extension automatically.
#
# Scaffolded by the config plugin; written only when missing, so edits survive
# `expo prebuild`.

# CocoaPods refuses an app and an extension that don't both use frameworks, so
# this follows the app target's setting.
linkage = ENV['USE_FRAMEWORKS'] || podfile_properties['ios.useFrameworks']
use_frameworks! :linkage => linkage.to_sym if linkage

pod 'RNWidget', :path => '<nativePodPath>'
