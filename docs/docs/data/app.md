---
title: "Updates from the app"
description: "Push a patch, replace shared state or request a refresh from React Native."
---

Import the `/app` entry point in the main React Native app. It uses the
linked `ReactWidgetCenter` native module. Keep it out of the widget bundle.

## Write a patch

```ts
import {
  isWidgetCenterAvailable, mergeWidgetState,
} from '@appsent-co/react-native-widget/app';

export function syncGoal(goal: number) {
  if (!isWidgetCenterAvailable()) return;
  mergeWidgetState({ goal, syncedAt: Date.now() });
}
```

The shared write methods enqueue a native update and request a reload.
An immediate synchronous read may still see the previous state. To wait
for a commit, use [`await store.merge(patch)`](./shared-storage.md).
The system chooses when the home screen refreshes.

| Function | Effect |
| --- | --- |
| `isWidgetCenterAvailable()` | Checks whether the native module is linked. |
| `getWidgetState(widgetId?)` | Reads the shared object. The JS wrapper returns `null` for a missing or malformed payload. |
| `subscribeWidgetState(listener)` | Delivers the initial state, then changes. Returns an unsubscribe function. |
| `setWidgetState(state, widgetId?)` | Replaces the entire stored object, including namespaces, and requests a reload. |
| `mergeWidgetState(patch, widgetId?)` | Shallowly merges top-level keys and requests a reload. A `null` patch value removes that key. |
| `reloadWidget(widgetId?)` | Requests a new snapshot with the existing data. |
| `publishWidgetPreviews()` | Requests updated picker previews on Android API 35+. Safe to call on iOS. |

Use JSON-compatible objects. A nested object in a patch replaces the old value
at that key. For example, `mergeWidgetState({ profile: { city: 'Lyon' } })`
replaces the whole `profile` object, including any existing name. Check
availability before using the state methods in a build without the module.

## Scope a reload

Omit `widgetId` or pass `null` to request a reload for all kinds. To target
the generated counter, pass the native kind or provider.

```ts
import { Platform } from 'react-native';
import { reloadWidget } from '@appsent-co/react-native-widget/app';

reloadWidget(Platform.OS === 'ios' ? 'RNWCounterWidget' : 'RnwCounterWidgetProvider');
```

This argument only filters which widgets reload. State is shared across the app.
Use [namespaces](./shared-storage.md) to separate stored values.
For per-placement preferences, read [instance configuration](./configuration.md).
For development-only bundle staging, see [Metro](../development/metro.md).
