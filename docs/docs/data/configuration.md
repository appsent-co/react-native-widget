---
title: "Widget configuration"
description: "Give two placements different settings while sharing the same widget component."
---

For two weather widgets showing different cities, make the city a configuration
parameter. A single shared storage key called `city` would change both.
Use that configuration parameter as a [storage namespace](./shared-storage.md)
to remember a separate favorite flag for each city.

## Declare the settings

Add this entry to the Expo plugin's `widgets` list.

```json
{
  "name": "weather",
  "displayName": "Forecast",
  "dataDriven": true,
  "configParams": [
    { "name": "city", "title": "City", "default": "Paris" },
    { "name": "metric", "title": "Use Celsius", "type": "boolean", "default": true }
  ]
}
```

The default type is `string`. Supported types are `string`, `boolean` and
`number`. Omitted defaults are an empty string, `false` or zero respectively.
Choose a unique identifier for each field and a nonempty title. Avoid
reserved native names such as `title`, `description` and `class`.

## Read settings in JavaScript

During render, use the configuration hook. In a loader, read `ctx.config`.
Validate values if a user or another process can change them.

```tsx
import { Text, useWidgetConfig } from '@appsent-co/react-native-widget';

export function CityLabel() {
  const { city, metric } = useWidgetConfig<{ city?: string, metric?: boolean }>();
  return <Text>{city || 'Paris'} · {metric === false ? '°F' : '°C'}</Text>;
}
```

An action receives only its bound parameters. For a city-specific button,
pass the city with the action descriptor, for example `favorite({ city })`.

## What the native side creates

- **iOS** generates a WidgetConfigurationIntent and an AppIntent timeline
  provider. Place two widgets, edit one city, and verify each placement after
  a refresh. The placeholder has no intent, so it stays neutral.
- **Android** supplies defaults in the Kotlin provider. To let users edit
  them, supply an [Android configuration activity](../platforms/android.md#configuration-activity).
  The plugin does not generate the editor UI.

Snapshot caches distinguish configurations. To test a change, load one city,
switch to another while offline, and check that the previous city's cached
content is never used as the new city's fallback.
