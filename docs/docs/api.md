---
title: "API reference"
description: "Find the right package entry point, public component and runtime helper."
---

## Entry points

| Import | Where to use it |
| --- | --- |
| `@appsent-co/react-native-widget` | Components, action and loader definitions, storage and render context |
| `@appsent-co/react-native-widget/headless` | Widget entry. Installs the runtime and exports registration helpers. |
| `@appsent-co/react-native-widget/app` | React Native app. State updates, reload requests, previews and development helpers. |
| `@appsent-co/react-native-widget/bundler` | Node build scripts and custom bundler integration |
| `@appsent-co/react-native-widget/metro` | CommonJS Metro configuration |
| `@appsent-co/react-native-widget/images.d.ts` | TypeScript declarations for static image imports |

## Components

All primitives accept a plain `style` object and optional `accentable`.
See [Layout](./renderer/layout.md), [Text and images](./renderer/text-and-images.md)
and [Controls](./renderer/controls.md).

| Component | Main props |
| --- | --- |
| `View` | `children` for a flex container |
| `Text` | `children`, `numberOfLines`, `ellipsizeMode` |
| `Image` | `source`, `resizeMode`, `widgetAccentedRenderingMode` |
| `Button` | `action` and label children |
| `Link` | `url` and label children |
| `Timer` | `from` or `to` in epoch milliseconds |
| `Toggle` | Exported with `value` and `action`. Use [a button](./data/actions.md#switch-a-setting) for an interactive switch in this release. |

## Widget runtime

| Signature | Result |
| --- | --- |
| `registerWidget(Component, name?, options?)` | Registers the component. Use an explicit name matching the plugin. Options are `loader` and `refresh`. |
| `defineAction(name, handler)` | A factory for `{ name, params }`. See [actions](./data/actions.md). |
| `defineLoader(name, fn)` | The loader name to pass to registration. See [loaders](./data/loaders.md). |
| `getWidgetStorage(key, fallback?)` | Current value or fallback when the key is missing. |
| `setWidgetStorage(key, value)` | Changes the current snapshot. Only successful actions persist writes. |
| `createWidgetStorage(widget, instanceId?)` | Scoped `get(key, fallback?)`, `set(key, value)` and `remove(key)`. |
| `widgetAssetUri(name)` | Stable image reference. Also exported by `/app` and `/headless`. |
| `useWidgetContext()` | `widget`, `platform` ('ios' or 'android'), `colorScheme`, `fontScale` and optional `osVersion`, `width`, `height`, `family` and `config`. |
| `useWidgetConfig<T>()` | Instance settings, defaulting to an empty object. |
| `useWidgetFamily()` | Family name or `undefined`. |
| `useColorScheme()` | `'light'` or `'dark'`. |
| `getWidgetPolicy(name)` | Registered [refresh policy](./data/refresh.md) or `{ kind: 'never' }`. |
| `getWidgetLoaderName(name)` | Registered loader name or `undefined`. |

## App and development tools

- [App state and reloads](./data/app.md) covers `setWidgetState`, `mergeWidgetState`,
  `getWidgetState`, `reloadWidget`, `isWidgetCenterAvailable` and `publishWidgetPreviews`.

### [Shared storage and assets](./data/shared-storage.md)

| App export | Result |
| --- | --- |
| `createWidgetStore(widget, instanceId?)` | A `WidgetStore` with synchronous `get()`, awaitable `merge(patch, widgetId?)` and `subscribe(listener)`. |
| `subscribeWidgetState(listener)` | Listens to the entire shared state. Both subscription APIs immediately report the current snapshot and return a cleanup function. |
| `createWidgetStorageAdapter(store, { read, write })` | Connects a `WidgetStorageAdapter` with async `pull()` and `push()`, plus `subscribe(onError)` for ordered writes. |
| `saveWidgetAsset(name, sourceUri)` | Resolves to a stable `widget-asset://` reference after copying the file. |
| `getWidgetAsset(name)` | Resolves to a local file URI or `null` for a missing copy. |
| `removeWidgetAsset(name)` | Resolves after removing the file. |

### Development tools

- [Metro](./development/metro.md) covers `withWidget` and `enableWidgetHotReload`.
  Custom development clients can use `stageDevBundle` or `stageDevBundleBytecode`
  followed by a reload.
- [Bundling](./getting-started/your-first-widget.md#2-bundle-the-entry) uses
  `react-native-widget build` or `buildWidgetBundle` from `/bundler`.
  Lower-level tools include `bundleOptions`, `patchHermesInterop`, `compileWidgetHbc`,
  `devBundleOptions`, `watchWidgetBundle` and `resolveHermesc`.
- [Node tests](./renderer/layout.md#test-a-built-widget-in-node) use
  `loadWidgetBundle`, `widgetBundleFromSource` and `storageJSON` from `/testing`.
- [Expo plugin options](./expo-plugin.md) control native generation.

## Low-level rendering

`renderWidgetOnce` renders an element to serialized nodes. `serializeNode`
and `serializeTree` convert instances to snapshot data. `renderRegisteredWidget`
returns an encoded tree for a registered widget. `invokeAction` returns an
encoded action result or a promise for that result.

`createWidgetComponent` creates a primitive with a named type. Adding a new
native view also requires renderer support. See [Architecture](./architecture.md)
for the host contract.
