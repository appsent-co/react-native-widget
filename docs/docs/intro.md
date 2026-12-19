---
title: "Introduction"
description: "Build home screen widgets with React, WidgetKit, Android RemoteViews and Expo SDK 58."
slug: /
hide_title: true
---

import PackageHeader from '@site/src/PackageHeader';

<PackageHeader />

Write a React component once and ship it as a **native home screen widget** on iOS and Android.
Handle taps while the app is closed, fetch a forecast in the background, or
send fresh data from your app after a sync.

[**Install →**](./getting-started/installation.md) · [Build a counter](./getting-started/your-first-widget.md) · [API reference](./api.md)

:::info Experimental release
Version 0.2.0 targets Expo SDK 58, React Native 0.88 and React 19.3.
Use a native build with Hermes on iOS 17+ or Android 12+. Expo Go cannot run the widget.
:::

## How a widget updates

The operating system displays a **snapshot**. On each update, Hermes runs the widget
bundle, React builds the component tree, and Yoga measures it. WidgetKit displays
SwiftUI views on iOS. An Android launcher displays RemoteViews. The snapshot
stays visible when the JavaScript runtime exits.

That changes how you write an interaction. The counter below reads a saved value
each time it renders. Its button carries the name of a handler that can run
later, even when the app is closed.

```tsx
import { registerWidget } from '@appsent-co/react-native-widget/headless';
import {
  Button, Text, View, defineAction, getWidgetStorage, setWidgetStorage,
} from '@appsent-co/react-native-widget';

const increment = defineAction('increment', () => {
  const count = getWidgetStorage<number>('count', 0);
  setWidgetStorage('count', count + 1);
});

function Counter() {
  const count = getWidgetStorage<number>('count', 0);
  return (
    <View style={{ flex: 1, padding: 16, gap: 12, backgroundColor: '#0F172A' }}>
      <Text style={{ fontSize: 24, color: '#FFFFFF' }}>Count: {count}</Text>
      <Button action={increment()} style={{ padding: 10, backgroundColor: '#1D4ED8' }}>
        <Text style={{ color: '#FFFFFF' }}>+1</Text>
      </Button>
    </View>
  );
}

registerWidget(Counter, 'counter');
```

The [first widget guide](./getting-started/your-first-widget.md) shows how to
package this component and add it to the home screen.

## Choose an update path

| What should change the widget? | Where to start |
| --- | --- |
| A button tap | [Actions and storage](./data/actions.md) |
| A change in your React Native app | [Updates from the app](./data/app.md) |
| A change from another widget or a local database | [Shared storage and assets](./data/shared-storage.md) |
| Fresh server data | [Loaders and fetch](./data/loaders.md) |
| A clock or countdown | [Native timers](./renderer/controls.md#timers) |
| A schedule | [Refresh policies](./data/refresh.md) |
| The user's choice of city or account | [Widget configuration](./data/configuration.md) |

## Try the examples

The [Expo example](https://github.com/appsent-co/react-native-widget/tree/main/example)
contains a counter, a bundled image and a weather widget. Its in-app gallery
helps you check the content. Use the system widget picker to test actions,
resizing and background refresh.
