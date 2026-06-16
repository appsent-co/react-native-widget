// ⚠️ GUARD — do not delete. This is intentionally not a real Expo app config.
//
// This workspace root is the `@appsent-co/react-native-widget` LIBRARY, not an
// Expo app. The hand-written native sources live here:
//   - android/   (the AppWidget RemoteViews renderer + Hermes JNI host)
//   - ios/       (the SwiftPM package: Sources/, Package.swift)
//
// Running an Expo command at the root — especially `expo prebuild --clean` —
// would treat this folder as an app and REGENERATE (delete) those dirs. Expo
// resolves the app config BEFORE it touches the native folders, so throwing here
// makes every Expo command abort at the root before it can clobber anything.
//
// The runnable example app is in ./example — run Expo commands from there:
//     cd example && npx expo prebuild
//
// (If you ever genuinely need to prebuild the LIBRARY itself, you don't — the
// native dirs are authored by hand and tracked in git, not generated.)

throw new Error(
  [
    '',
    '🚫 Refusing to run an Expo command at the workspace root.',
    '',
    '   This is the @appsent-co/react-native-widget LIBRARY, not an app.',
    '   `expo prebuild`/`expo run:*` here would DELETE the hand-written',
    '   android/ and ios/ native sources.',
    '',
    '   👉 Run it from the example app instead:',
    '        cd example && npx expo prebuild',
    '',
    '   (Guard lives in ./app.config.js — see the comment there.)',
    '',
  ].join('\n'),
);
