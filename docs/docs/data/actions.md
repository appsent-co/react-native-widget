---
title: "Actions and storage"
description: "Handle taps in a fresh Hermes runtime and keep state across renders."
---

Every tap starts a fresh runtime. Register the handler at module scope and
pass it the smallest set of JSON values needed to identify what changed.

## Bind parameters

```tsx
import {
  Button, Text, defineAction, getWidgetStorage, setWidgetStorage,
} from '@appsent-co/react-native-widget';

const add = defineAction('add', ({ amount }) => {
  if (typeof amount !== 'number') throw new Error('Expected a number');
  const previous = getWidgetStorage<number>('count', 0);
  setWidgetStorage('count', previous + amount);
});

export function AddFive() {
  return <Button action={add({ amount: 5 })}><Text>+5</Text></Button>;
}
```

`defineAction` returns a factory. Calling `add({ amount: 5 })` during
render produces the following object, which travels with the native view.

```json
{ "name": "add", "params": { "amount": 5 } }
```

On tap, the host looks up `add` by name and invokes it with the parameters.
Read the latest count in the handler. Binding the count at render time could
overwrite changes the app made between the snapshot and the tap.

## Switch a setting

```tsx
import {
  Button, Text, defineAction, getWidgetStorage, setWidgetStorage,
} from '@appsent-co/react-native-widget';

const flip = defineAction('flipFavorite', () => {
  setWidgetStorage('favorite', !getWidgetStorage('favorite', false));
});

export function Favorite() {
  const saved = getWidgetStorage('favorite', false);
  return (
    <Button action={flip()} style={{ padding: 12 }}>
      <Text>{saved ? 'Remove favorite' : 'Add favorite'}</Text>
    </Button>
  );
}
```

## What persists

- `getWidgetStorage(key, fallback)` reads a snapshot. A missing key uses the
  fallback. Stored `false`, `0` and `null` keep their values.
- Only successful **actions** persist `setWidgetStorage` changes. Writes in
  render functions or loaders disappear when the call finishes.
- An action may return a promise. If it throws, rejects or returns a value
  that cannot be serialized, the host discards its pending writes.
- iOS coordinates the entire action with other storage operations. Android
  serializes actions and merges changed keys into the latest store. An app
  write to the same key can still conflict on Android.
- A state change requests a refresh of all installed widget instances.
  The launcher controls when new snapshots appear.

For independent values per widget or configured instance, use
[`createWidgetStorage`](./shared-storage.md) and bind the relevant identifier
to each action. To follow a tap from the app, use a scoped subscription or
`subscribeWidgetState` from the [app API](./app.md).
