---
title: "Multiple widgets"
description: "Register independent components in one bundle and connect them to separate native providers."
---

Each widget has a unique **registration name** shared by the Expo config and
the bundle. The system picker shows each entry separately. A user can also
place multiple copies of one entry with [different settings](../data/configuration.md).

## Add a second entry

Keep the counter from [Your first widget](./your-first-widget.md). Add a
second component to show the goal set by the app.

```tsx title="widget/Goal.tsx"
import { Text, View, getWidgetStorage } from '@appsent-co/react-native-widget';

export function Goal({ label = 'Daily goal' }: { label?: string }) {
  const goal = getWidgetStorage<number>('goal', 10);
  return (
    <View style={{ flex: 1, padding: 16 }}>
      <Text>{label}</Text>
      <Text style={{ fontSize: 26 }}>{goal}</Text>
    </View>
  );
}
```

Import `Goal` and add the registration alongside `registerWidget(Counter, 'counter')`.

```tsx
import { Goal } from './Goal';

registerWidget(Goal, 'goal');
```

## Extend the plugin's widgets array

```json
{
  "widgets": [
    { "name": "counter", "displayName": "Counter" },
    {
      "name": "goal",
      "displayName": "Daily goal",
      "props": { "label": "Today’s target" },
      "families": ["systemSmall", "systemMedium"]
    }
  ]
}
```

Rebuild the bundle and native targets. The iOS plugin writes one widget bundle
with a separate kind for each entry. Android gets one provider per entry.
A single `mergeWidgetState({ goal: 20 })` call updates the goal and leaves
`count` alone. To reuse a key name without sharing its value, use
[scoped storage](../data/shared-storage.md) with a different name per widget.

## Keep names stable

The plugin derives native identifiers from registration names. For example,
`goal` becomes `RNWGoalWidget` on iOS and `RnwGoalWidgetProvider` on Android.
Change `displayName` to adjust the picker label. Renaming a kind or provider
can disconnect an existing placement.

Use unique action and loader names across the whole bundle. Each registry is
shared across components during a run. See the [Expo plugin reference](../expo-plugin.md)
for explicit name overrides.
