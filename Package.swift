// swift-tools-version:6.0
//
// Swift Package Manager manifest for the iOS half of
// @appsent-co/react-native-widget. Mirrors the CocoaPods podspec
// (RNWidget.podspec) and the example xcodegen project (example/ios/project.yml):
// the same sources compile under all three.
//
//   • hermes            — binaryTarget over the prebuilt full Hermes xcframework
//                         (native/vendor/hermes.xcframework).
//   • yoga              — the vendored Yoga C++ engine (native/vendor/yoga).
//   • rnw_host_core     — the platform-neutral C++ cores (native/host-core/src),
//                         depends on yoga + hermes for <jsi/jsi.h>, <hermes/...>,
//                         <yoga/Yoga.h>, "rnwcore/...".
//   • RNWidgetHost      — the ObjC++ Hermes shim (ios/Sources/RNWidgetHost) that
//                         calls into rnw_host_core; its include/ holds the ObjC
//                         facade header Swift consumes.
//   • RNWidget          — the SwiftUI renderer + WidgetKit integration
//                         (ios/Sources/RNWidget).
//
// `swift build` here targets macOS by default and pulls WidgetKit / iOS-only
// Swift; validate the manifest with `swift package dump-package`. Real iOS
// builds go through xcodebuild (the example) or the CocoaPods path.
import PackageDescription

// Header search paths shared by the C-family targets, expressed relative to each
// target's own source dir (SwiftPM resolves -I relative to the target path).
let vendorIncludeFromHostCore: [CXXSetting] = [
    // packages/react-native-widget/native/host-core (the target path) -> repo root
    .unsafeFlags([
        "-I", "../../../../native/vendor/include", // <jsi/jsi.h>, <hermes/hermes.h>
        "-I", "../vendor/yoga",                    // <yoga/Yoga.h>
        "-I", "include",                           // "rnwcore/..."
    ]),
    .define("RNW_SPM", to: "1"),
]

let package = Package(
    name: "RNWidget",
    platforms: [
        .iOS("15.1"),
    ],
    products: [
        .library(name: "RNWidget", targets: ["RNWidget"]),
    ],
    targets: [
        // Prebuilt full Hermes VM (eval .js source — no hermesc step needed).
        .binaryTarget(
            name: "hermes",
            path: "native/vendor/hermes.xcframework"
        ),

        // Vendored Yoga C++ engine. Sources live under packages/react-native-widget/native/vendor/yoga/yoga;
        // the publicHeadersPath points at the dir holding <yoga/Yoga.h>.
        .target(
            name: "yoga",
            path: "packages/react-native-widget/native/vendor/yoga",
            publicHeadersPath: ".",
            cxxSettings: [
                .unsafeFlags(["-I", "."]),
            ]
        ),

        // The platform-neutral C++ host cores.
        .target(
            name: "rnw_host_core",
            dependencies: ["yoga", "hermes"],
            path: "packages/react-native-widget/native/host-core",
            sources: ["src"],
            publicHeadersPath: "include",
            cxxSettings: vendorIncludeFromHostCore
        ),

        // ObjC++ Hermes shim. Calls into rnw_host_core; its include/ holds the
        // ObjC facade header (RNWidgetHermesHost.h) that RNWidget (Swift) imports.
        .target(
            name: "RNWidgetHost",
            dependencies: ["rnw_host_core", "yoga", "hermes"],
            path: "packages/react-native-widget/ios/Sources/RNWidgetHost",
            publicHeadersPath: "include",
            cxxSettings: [
                .unsafeFlags([
                    "-I", "../../../../../native/vendor/include",
                    "-I", "../../../native/vendor/yoga",
                    "-I", "../../../native/host-core/include",
                    "-I", "include",
                ]),
            ]
        ),

        // SwiftUI renderer + WidgetKit integration.
        .target(
            name: "RNWidget",
            dependencies: ["RNWidgetHost"],
            path: "packages/react-native-widget/ios/Sources/RNWidget"
        ),
    ],
    cxxLanguageStandard: .cxx20
)
