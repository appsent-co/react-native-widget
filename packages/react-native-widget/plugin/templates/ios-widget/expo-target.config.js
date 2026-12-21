/** @type {import('@bacons/apple-targets/app.plugin').Config} */
// Scaffolded by @appsent-co/react-native-widget. Set the deployment target,
// App Group and extension identifier through the plugin options.
module.exports = {
  type: 'widget',
  // `name` MUST equal this directory's name: @bacons/apple-targets' Podfile
  // loader opens `target '<dir>' do` (basename of the target dir), so the Xcode
  // target name has to match the dir for pods.rb to attach to it. The
  // human-facing name lives in each Widget's `.configurationDisplayName(...)`
  // (index.swift) and the extension's CFBundleDisplayName (Info.plist).
  name: <targetName>,
  displayName: <displayName>,
  deploymentTarget: <iosDeploymentTarget>,
  frameworks: ['SwiftUI', 'WidgetKit'],
  entitlements: {
    'com.apple.security.application-groups': [<appGroup>],
  },
};
