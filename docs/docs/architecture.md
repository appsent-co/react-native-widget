---
title: "Architecture"
description: "Follow a widget update from bundle evaluation through React, Yoga and the native host."
---

The React Native app and the widget have different lifetimes. The app can
write shared data while it runs. A widget must be able to render and handle
a tap after that app process exits.

## From request to snapshot

1. **Start Hermes.** The native host creates a runtime, installs layout,
   logging and networking services, and evaluates the widget bundle.
   `/headless` installs the runtime entry points. Module-level code registers
   widgets, loaders and actions.
2. **Load once.** A data-driven request awaits a named loader. Native code
   can reuse its result for multiple sizes or appearances.
3. **Render synchronously.** The React reconciler converts the component
   into a serializable tree. Yoga calculates frames. Native text measurement
   helps determine line wrapping.
4. **Publish.** WidgetKit gets timeline entries containing SwiftUI content.
   Android gets RemoteViews and WorkManager instructions. The host can
   discard Hermes once it has the snapshot and refresh policy.

## From tap to state

A button keeps an action name and JSON parameters in its snapshot. WidgetKit
uses an App Intent. Android uses a PendingIntent and an action receiver.
A new runtime runs the registered handler against the latest storage snapshot.
The host persists changed keys and requests a new render.

Persisted state, user configuration and cached snapshots serve different
purposes. State is shared. Configuration describes a placement. The cache
stores a previously rendered tree to display if the next update fails.

The app and widget read the same JSON snapshot. Each namespaced value has
its own top-level key, preserving independent changes during an action.
iOS coordinates a shared App Group file and signals changes through Darwin
notifications. Android observes DataStore transactions. A running app can
[listen, mirror snapshots to a database or copy managed files](./data/shared-storage.md).
Image references resolve at render time so image bytes stay out of JSON.

## Runtime limits

Module variables disappear after the runtime exits. Keep render functions
synchronous. Use [loaders](./data/loaders.md) for asynchronous data and
[actions](./data/actions.md) for mutations. The host's timeout shim queues
a microtask without honoring the requested delay. Intervals never fire.
Use [refresh policies](./data/refresh.md) and native timers for time-based UI.

The [host protocol](https://github.com/appsent-co/react-native-widget/blob/main/protocol/PROTOCOL.md)
defines the bridge, snapshot format, layout inputs and conformance fixtures.
