/** @type {import('@bacons/apple-targets/app.plugin').Config} */
// Scaffolded by @appsent-co/react-native-widget (config plugin). Edit freely —
// the plugin only writes this file when it is missing, so your changes survive
// `expo prebuild`. `@bacons/apple-targets` reads it to create the WidgetKit
// extension target, mirrors the app group below onto the target, and links the
// SwiftUI/WidgetKit system frameworks. The RNWidget renderer pod is attached via
// pods.rb in this same directory.
module.exports = {
  type: 'widget',
  // `name` MUST equal this directory's name: @bacons/apple-targets' Podfile
  // loader opens `target '<dir>' do` (basename of the target dir), so the Xcode
  // target name has to match the dir for pods.rb to attach to it. The
  // human-facing name lives in each Widget's `.configurationDisplayName(...)`
  // (index.swift) and the extension's CFBundleDisplayName (Info.plist).
  name: '<targetName>',
  deploymentTarget: '<iosDeploymentTarget>',
  frameworks: ['SwiftUI', 'WidgetKit'],
  entitlements: {
    'com.apple.security.application-groups': ['<appGroup>'],
  },
};
