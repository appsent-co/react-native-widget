# Hermes JNI host

[`HermesWidgetHost.cpp`](HermesWidgetHost.cpp) connects Kotlin to the
[shared dispatcher](../../../../native/host-core/src/Dispatcher.cpp).
Each render or action starts a fresh Hermes runtime. The
[widget protocol](../../../../../../protocol/PROTOCOL.md) specifies the
JavaScript entry points, JSON shapes, fallback behavior and layout input.

## Android responsibilities

- Pass JSON across JNI as UTF-8 byte arrays. JNI strings use modified UTF-8,
  which can corrupt emoji when decoded as standard UTF-8.
- Bind text measurement to the active JNI session. Yoga calls the measurement
  function on the owner thread while computing layout.
- Send fetch requests to OkHttp. Deliver serialized responses to the mailbox
  using the session token and request ID. Only the owner thread touches JSI.
- Return serialized trees and the refresh policy to Kotlin. The Android
  renderer turns the selected tree into RemoteViews.

## Build dependencies

[`CMakeLists.txt`](CMakeLists.txt) compiles the shared core into `rnwidget`.
Gradle supplies Hermes, JSI and Yoga through Prefab. The library links
`hermes-engine::hermesvm`, `ReactAndroid::jsi`, `ReactAndroid::reactnative`
and Android's `log`. Use the shared C++ standard library to match the Prefab
dependencies.

## Runtime constraints

The [bundler](../../../../bundler.mjs) rewrites esbuild's CommonJS export
getters for Hermes versions that capture the last loop binding. Keep the
production and development bundle paths on the same transform.

Hermes runs promise jobs during explicit microtask drains. Timers cannot
schedule future widget updates. Use the widget refresh policy for that.
