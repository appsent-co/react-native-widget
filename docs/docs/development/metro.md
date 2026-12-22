---
title: "Metro and hot reload"
description: "Rebuild the widget bundle on the same Metro server used by the app."
---

First [install a native build](../getting-started/your-first-widget.md)
and place the widget. Keep the development app running while you edit so
it can receive changes from Metro.

## Wrap Metro's configuration

```js title="metro.config.js"
const { getDefaultConfig } = require('expo/metro-config');
const { withWidget } = require('@appsent-co/react-native-widget/metro');

module.exports = withWidget(getDefaultConfig(__dirname));
```

If your app already wraps the Metro config, pass the resulting object to
`withWidget`. The wrapper preserves the existing middleware. The default
entry is `widget/index.tsx`.

## Enable updates in the app

```ts
import { enableWidgetHotReload } from '@appsent-co/react-native-widget/app';

if (__DEV__) enableWidgetHotReload();
```

Call this once in your app entry or root initialization code. Restart Metro
with `npx expo start` and open the development build. On the first successful
poll and each version change, the app stages the current bundle and requests
a reload. If the download fails, the next poll retries it. A reinstall ignores
previously staged bundles and uses the embedded widget until the next sync.
The system may take time to display the new snapshot.

## Options

| Option | Default | Purpose |
| --- | --- | --- |
| `entry` | `widget/index.tsx` | Path relative to the project root. Set on `withWidget`. |
| `basePath` | `/__rnw` | Path prefix. Set the same value on both helpers. |
| `devServerUrl` | Metro origin | Override the development server origin in the app. |
| `pollMs` | `1000` | Set to zero to rely on Metro's update hook alone. |
| `bytecode` | `false` | Stage Hermes bytecode for measurements closer to a release build. |
| `widgetId` | `null` | Limit reloads to a native kind or provider. The staged bundle is shared. |

`enableWidgetHotReload` returns a cleanup function that stops polling and
removes the hook. It does nothing in a release build.

To check the default server, open `http://localhost:8081/__rnw/version`
on the development machine. Its version should increase after a successful
edit. Rebuild native code after changing the plugin, entitlements, provider
metadata or dependencies. A release build always uses embedded resources.
