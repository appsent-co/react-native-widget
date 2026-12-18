# Attaches the @appsent-co/react-native-widget iOS runtime (pod name `RNWidget`)
# to this WidgetKit extension target. `@bacons/apple-targets` evals this file
# inside `target '<widget dir>' do … end`, so the pod brings the renderer
# sources, the vendored Hermes xcframework (embedded), the host-core / Yoga C++,
# and `OTHER_LDFLAGS = -ObjC` to the extension automatically.
#
# Scaffolded by the config plugin; written only when missing, so edits survive
# `expo prebuild`.
pod 'RNWidget', :path => '<nativePodPath>'
