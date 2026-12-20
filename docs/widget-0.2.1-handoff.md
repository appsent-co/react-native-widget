# Widget library 0.2.1 review

Changes since 0.2.0, including [the library fixes](https://github.com/appsent-co/react-native-widget/pull/2) and [the renderer refactor](https://github.com/appsent-co/react-native-widget/pull/3).
The storage key format, peer ranges, iOS 17 extension minimum and RNWAppGroup key are unchanged.

| Item | Implementation and upgrade notes |
| --- | --- |
| 1 | iOS renders emoji as inline images to avoid stale frames after actions. |
| 2 | Android refreshes other widget instances and providers after state changes. |
| 3 | Large Android text bitmaps use shared memory with a separate budget. |
| 4 | Android distributes available image bytes by displayed area with a floor. Downscaling remains possible. |
| 5 | Android clips images to their border radius. |
| 6 | Android now selects small below 280 dp wide, otherwise large at 290 dp tall or above and medium below that. |
| 7 | Set `accessibilityHidden` to hide decorative elements. |
| 8 | An iOS View with `accessibilityLabel` now replaces its children with one accessibility element. Keep buttons outside it. |
| 9 | Read `platform` and `osVersion` from `useWidgetContext()` and loader context. |
| 10 | Use `compareAndRemoveWidgetState(key, expected)` from `/app` or scoped store `compareAndRemove(key, expected)`. iOS coordinates action reads and writes, so long actions can delay writers. |
| 11 | Widget `displayName` and `description` accept locale maps as well as strings. |
| 12 | Set `iosWidgetBundleIdentifier` to a full identifier or a dot-prefixed suffix. Preserve existing `iosKind` and `androidClassName`. |
| 13 | Unchanged generated files retain their modification times. |
| 14 | The plugin writes extension version keys. Verify final EAS archive versions before release. |
| 15 | The extension gets a privacy manifest when absent. Review any existing manifest separately. |
| 16 | Exclude pods.rb from extension resources. |
| 17 | Clean prebuild guidance covers the upstream apple-targets failure. No upstream patch. |
| 18 | `/testing` exports `createYogaLayoutFn`, `layoutTree` and `androidBitmapBudget`. |
| 19 | Android logs bitmap reductions and drops. |
| 20 | Set plugin `entry` to build and stage JS and Hermes bytecode during prebuild. Omit it to keep manual staging. |
| 21 | Run `npx react-native-widget build --entry widget/index.tsx --out-dir widget/dist` or call `buildWidgetBundle` from `/bundler`. Those paths are the defaults. |
| 22 | Add `--check` for in-memory validation. Use `--config file.json` for options outside app.json and `--max-image-bytes` or `maxImageBytes` for an optional limit. |
| 23 | `/testing` exports `storageJSON`, `loadWidgetBundle` and `widgetBundleFromSource`. See [the example](docs/renderer/layout.md#test-a-built-widget-in-node) for render, action and policy calls. |
| 24 | The generated iOS target config follows deployment target, group and identifier changes via atomic replacement. |
| 25 | Text and nested spans support `style.textDecorationLine` with `none`, `line-through`, `underline` and `underline line-through`. |

## Verification

- iPhone 17 simulator, iOS 27.2. The medium and large emoji widgets each repainted on five consecutive taps. Checked grouped and hidden accessibility elements.
- Pixel 8 emulator, API 35. Checked cold process refresh across three instances, four requested sizes with 12 Nunito labels, two images, clipping and accessibility hierarchy.
- Both launchers. Checked light and dark decorations, nested overrides, wrapping, truncation and custom fonts. Node tests compare layout frames.
- Local Expo prebuild from empty native and output directories. Verified matching assets, extension identifier suffix and a deployment target change. Compared bytecode across checkout paths.
- Physical iPhone Duo, signed Release build. Both timers advanced by 12 seconds over a 12-second interval. A tap updated the emoji counter and card color. Stationary timers remained frozen on the iPhone 17 simulator, including native SwiftUI controls outside the widget tree.
- Outstanding checks include physical Android devices, spoken VoiceOver and TalkBack, remote EAS builds, concurrent storage races under load and the consuming app's own integration tests.
