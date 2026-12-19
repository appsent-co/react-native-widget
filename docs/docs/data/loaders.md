---
title: "Loaders and fetch"
description: "Fetch a small JSON response before the synchronous widget render."
---

A loader runs before rendering. Use it for data that can change while the
app is closed. Use an [app update](./app.md) instead when the app already
has the latest value.

## Register the loader

This example expects your endpoint to return a JSON object with a string
`summary`. Replace the example URL with your service. For a complete sample,
see the repository's [weather loader](https://github.com/appsent-co/react-native-widget/blob/main/example/widget/WeatherWidget.tsx).

```tsx title="widget/index.tsx"
import { registerWidget } from '@appsent-co/react-native-widget/headless';
import { Text, defineLoader } from '@appsent-co/react-native-widget';

const forecast = defineLoader('forecast', async ({ config }) => {
  const city = typeof config?.city === 'string' ? config.city : 'Paris';
  const url = 'https://example.com/forecast?city=' + encodeURIComponent(city);
  const response = await fetch(url);
  if (response.status < 200 || response.status >= 300) {
    throw new Error('Forecast request failed with ' + response.status);
  }
  const payload = await response.json();
  if (typeof payload?.summary !== 'string') throw new Error('Missing summary');
  return { city, summary: payload.summary };
});

function Weather({ data }: { data?: { city: string, summary: string } }) {
  return <Text>{data ? data.city + ' · ' + data.summary : 'Loading weather…'}</Text>;
}

registerWidget(Weather, 'weather', {
  loader: forecast,
  refresh: { kind: 'periodic', everyMs: 30 * 60_000 },
});
```

## Enable native loading

Use this entry in the plugin's `widgets` array. The widget name is `weather`.
The separate name `forecast` identifies the loader inside JavaScript.

```json
{
  "name": "weather",
  "dataDriven": true,
  "configParams": [{ "name": "city", "title": "City", "default": "Paris" }]
}
```

Rebuild the bundle and native providers. Gallery previews can skip the network
entirely. Make the component useful when `data` is absent. After a successful
update, a release build can display a cached snapshot if a later request fails.

## Loader context

The loader receives `widget`, `props` and a `storage` snapshot. The host can
also supply `platform`, `osVersion`, `width`, `height`, `family`, `colorScheme`, `fontScale` and
`config`. A single load can feed several sizes or appearances. Return the data
needed for all variants and choose what to show in the component.

## Fetch limits

Use a URL, an optional `method`, string headers and a string `body`.
Read responses with `text()` or `json()`. Check the numeric HTTP status
because the native bridge can report a successful transport for a non-2xx
response. Network failures reject the promise.

| Limit | Current host |
| --- | --- |
| Response body | 256 KiB of text or JSON |
| Requests | 16 per runtime, up to two in flight |
| Loader wait | 8 seconds on iOS, 20 seconds on Android |
| Action wait | 8 seconds on both platforms |

Keep synchronous work short. The deadline limits asynchronous waiting.
For images, [prepare a local file](../renderer/text-and-images.md#show-an-image-from-the-app).
