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
