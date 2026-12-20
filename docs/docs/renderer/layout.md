---
title: "Layout and appearance"
description: "Use Yoga to adapt a widget to available space, text scale, widget family and color scheme."
---

Use `View` for layout. Yoga measures a column the size of the widget, then
positions each child within its parent. The native renderer paints those
frames. Use a plain object for `style`.

## Design for the available width

This component hides the secondary line when there is little horizontal space
or the user has chosen larger text.

```tsx
import { Text, View, useWidgetContext } from '@appsent-co/react-native-widget';

export function Progress() {
  const { width, fontScale, colorScheme } = useWidgetContext();
  const compact = (width ?? 0) / fontScale < 200;
  const dark = colorScheme === 'dark';
  const color = dark ? '#F8FAFC' : '#0F172A';
  return (
    <View style={{
      flex: 1, justifyContent: 'center', gap: 6, padding: 12,
      backgroundColor: dark ? '#0F172A' : '#F8FAFC',
    }}>
      <Text style={{ color, fontSize: 22, fontWeight: 'bold' }}>7 of 10</Text>
      {!compact && <Text style={{ color }}>Three tasks left today</Text>}
    </View>
  );
}
```

`width` and `height` are points on iOS and dp on Android. They can be absent
in standalone tests. The host already applies `fontScale` when it measures
text. Use the value to simplify the layout without scaling the font twice.

## Supported layout properties

| Purpose | Style keys |
| --- | --- |
| Size | `width`, `height`, their `min` and `max` variants, `aspectRatio` |
| Direction and wrapping | `flexDirection`, `flexWrap` |
| Space distribution | `flex`, `flexGrow`, `flexShrink`, `flexBasis`, `justifyContent` |
| Alignment | `alignItems`, `alignSelf`, `alignContent` |
| Spacing | `padding`, `margin`, axis and edge variants, `gap`, `rowGap`, `columnGap` |
| Position | `position`, `top`, `right`, `bottom`, `left`, `start`, `end` |
| Hide a node | `display: 'none'` |

Use finite numbers for gaps. Lengths accept numbers, percentages and `'auto'`
where supported. A positive `flex` sets grow to that value, shrink to 1 and
basis to 0. Explicit longhand values take precedence.

## Appearance and family

`useColorScheme()` returns `'light'` or `'dark'`. `useWidgetFamily()` gives
the family when supplied by the host. On iOS, select supported families in
the [Expo config](../expo-plugin.md). On Android, the launcher can request
several sizes for one placement. Check dimensions for content that must fit
precisely.

Colors accept short and long hex, including alpha last, comma-separated
`rgb()` and `rgba()` values, and supported named colors. Set foreground and
background colors together. Verify contrast in both appearances and in
[WidgetKit's accented mode](../platforms/ios.md#appearance).

## Test layout in Node

Import the ESM testing entry in Node. Supply a text measurer to model specific
font metrics. Without one, layout estimates the text dimensions.

```js
import { layoutTree, androidBitmapBudget } from '@appsent-co/react-native-widget/testing';

const nodes = JSON.parse(treeJson);
layoutTree(nodes, 360, 344, {
  textMeasurer: (metrics, width) => ({ width: Math.min(width || 180, 180), height: 36 }),
});
const budget = androidBitmapBudget(nodes, { density: 3, sizes: 4, appearances: 2, screenPixels: 1080 * 2400 });
```

`layoutTree` writes frames onto the supplied nodes. The budget reports each
image allocation and initial text share in bytes for one variant. Set `screenPixels`
to the physical display width times height to estimate the separate `sharedBytes`
pool for full-resolution text. Omitting it assumes inline data only. Compression
can free space for later labels. Use `createYogaLayoutFn({ textMeasurer })`
when supplying an engine directly to `renderRegisteredWidget`.

## Test a built widget in Node

Use a trusted local bundle. Each call gets fresh globals so the next render
must receive the state returned by the action. The helper uses Yoga and
accepts an optional `textMeasurer` for layout tests.

```js
import { loadWidgetBundle, storageJSON } from '@appsent-co/react-native-widget/testing';

const bundle = loadWidgetBundle('widget/dist/widget.bundle.js');
const storage = storageJSON('tasks', { snapshot: [{ id: 1, done: false }] });
const options = { width: 338, height: 158, family: 'systemMedium', platform: 'ios' };
const before = bundle.render('schedule', { ...options, storage });
const { state } = await bundle.invokeAction('done', { id: 1 }, storage);
const after = bundle.render('schedule', { ...options, storage: state });
const policy = bundle.getPolicy('schedule');
```

Use your registered widget and action names. An optional third argument to
`storageJSON` scopes the values to an instance. For a source string, use
`widgetBundleFromSource(code)`. The bundle also exposes `names()`.

For CI, call `buildWidgetBundle({ entry, widgets, check: true, maxImageBytes })`
from `@appsent-co/react-native-widget/bundler`. It returns a promise for
`{ code, imageBytes }` and does not run the Hermes compiler. The check rejects
external imports and tests every configured family on both platforms in both
themes with empty storage. Only `Intl.DateTimeFormat` and `Intl.NumberFormat`
are available in the test runtime. Set `check: false` or omit it to write
source and bytecode to `outDir` under `projectRoot`.
