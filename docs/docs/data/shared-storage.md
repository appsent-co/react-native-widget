---
title: "Shared storage and assets"
description: "Isolate widget state by name or instance, listen for changes, sync an app database and share local files."
---

Use a **namespace** when widgets need independent values for the same key.
For example, two forecasts can each have a `favorite` flag. The app and the
widget use the same pair of names to access a forecast, even after either
process exits.

Rebuild the native app and widget after upgrading. The new methods need the
updated native module on both platforms. Existing unscoped keys keep their values.

## Choose a namespace

| Data | Widget code | React Native app |
| --- | --- | --- |
| One setting across all widgets | `getWidgetStorage('units')` | `mergeWidgetState({ units: 'metric' })` |
| Shared by all forecasts | `createWidgetStorage('weather')` | `createWidgetStore('weather')` |
| Specific to Paris | `createWidgetStorage('weather', 'Paris')` | `createWidgetStore('weather', 'Paris')` |

Both names are nonempty strings. Use a stable ID from your app or
[widget configuration](./configuration.md), such as a city ID, account ID
or saved layout ID. Two placements with identical names share values.
For independent copies, give each a different ID in its configuration.
These IDs are explicit and portable across platforms. Removing a placement
doesn't delete its data.

### Handle a widget tap

Bind the ID when rendering the button. A tap starts a fresh runtime and the
action receives only its parameters. Read the latest value inside the action.

```tsx title="widget/Favorite.tsx"
import {
  Button, Text, createWidgetStorage, defineAction, useWidgetConfig,
} from '@appsent-co/react-native-widget';

const toggle = defineAction('toggleCity', ({ city }) => {
  if (typeof city !== 'string' || !city.trim()) return;
  const storage = createWidgetStorage('weather', city);
  storage.set('favorite', !storage.get('favorite', false));
});

export function Favorite() {
  const { city = 'Paris' } = useWidgetConfig<{ city?: string }>();
  const id = city.trim() || 'Paris';
  const saved = createWidgetStorage('weather', id).get('favorite', false);
  return (
    <Button action={toggle({ city: id })}>
      <Text>{saved ? 'Unfavorite' : 'Favorite'}</Text>
    </Button>
  );
}
```

`storage.get(key, fallback)` reads the current snapshot. `storage.set(key, value)`
and `storage.remove(key)` persist only when the action succeeds. A stored
`null` is a value here. To delete a key from an action, call `remove`.
Loaders and components can read scoped values, but their writes are discarded.

### Write from the app and listen for changes

```ts title="app/forecast.ts"
import { createWidgetStore } from '@appsent-co/react-native-widget/app';

export const paris = createWidgetStore('weather', 'Paris');

export async function updateForecast(temperature: number) {
  await paris.merge({ temperature });
  return paris.get();
}

export function watchFavorite(onChange: (value: boolean) => void) {
  return paris.subscribe(state => onChange(state.favorite === true));
}
```

`merge` updates top-level keys and requests a reload. Await it before reading
back the result. The OS schedules the visual update separately.
`await paris.merge({ temperature: null })` deletes a key. For nested objects,
send the complete new value. A second optional argument to `merge` limits the
reload to a [native kind or provider](./app.md#scope-a-reload).

Subscriptions immediately deliver the current object, then report changes
in that namespace. In React, return the cleanup function from the effect.

```tsx
useEffect(() => watchFavorite(setFavorite), []);
```

Use `subscribeWidgetState(listener)` from `/app` to watch the entire raw
object, including unscoped values. Each subscription returns an unsubscribe
function. iOS uses an App Group file and Darwin notifications. Android
observes Jetpack DataStore. When the app becomes active, it reads the
latest state again. Several updates can arrive as one snapshot. A stopped
app runs no JavaScript listeners.

:::caution Whole-store replacement
`setWidgetState` replaces **all** keys, including namespaced values, even
when you target a specific reload. Use `mergeWidgetState` for legacy patches
and `store.merge` for scoped patches. Namespaces organize one shared JSON
object. Reserve the `@rnw/1/` key prefix for the library.
Namespaces don't provide access control or encryption. Keep secrets out
of widget state and shared files.
:::

## Connect an existing database

An adapter runs in the React Native app. Implement `read` and `write` with
your existing storage library. Both may return a promise. The example accepts
a string store with a `getItem` and `setItem` API.

```ts title="app/persistence.ts"
import {
  createWidgetStorageAdapter, createWidgetStore, type WidgetState,
} from '@appsent-co/react-native-widget/app';

type Database = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
};

export function connectForecast(db: Database) {
  const key = 'forecast:Paris';
  return createWidgetStorageAdapter(createWidgetStore('weather', 'Paris'), {
    async read() {
      const raw = await db.getItem(key);
      return raw === null ? null : JSON.parse(raw) as WidgetState;
    },
    async write(state) {
      await db.setItem(key, JSON.stringify(state));
    },
  });
}
```

Decide which copy should win on startup.

- **The widget may have changed while the app was closed.** Use
  `await sync.push()` to export the current namespace to the database.
- **The database has fresh data.** Use `await sync.pull()` to import a
  shallow patch and request a reload. A `null` result skips the import.
  Missing keys stay intact. A `null` field deletes that key. The adapter skips
  keys that changed between the start and end of an asynchronous read.
- **Keep the database updated.** `sync.subscribe(onError)` exports the current
  snapshot immediately, including an empty object, then queues subsequent
  writes in order. Unsubscribe on unmount or account change. An in-flight
  write can finish after you unsubscribe.

```ts
const sync = connectForecast(db);
await sync.pull(); // Only when this database has the latest values.
const stop = sync.subscribe(error => console.error('Forecast sync failed', error));
// Call stop() when you disconnect.
```

`pull` and `push` reject on adapter errors. A failed write doesn't block later
writes. Call `pull` explicitly after external changes. Avoid calling it in
response to the adapter's own writes. Widgets still use native storage while
the app is closed. Concurrent edits to different keys survive. If two writers
commit to the same key, the later commit wins. Use non-null values when
round-tripping through a patch because `null` in a patch deletes a field.

## Share images and files

Download a file in the app and wait for the download or file write to finish.
Pass a local URI to `saveWidgetAsset`. Native code copies it into the iOS
App Group or Android app files directory and returns a stable
`widget-asset://` reference. Only that short string travels through JSON.

```ts title="app/avatar.ts"
import {
  createWidgetStore, removeWidgetAsset, saveWidgetAsset,
} from '@appsent-co/react-native-widget/app';

const profile = createWidgetStore('profile');

export async function updateAvatar(localUri: string) {
  const avatar = await saveWidgetAsset('avatar.jpg', localUri);
  await profile.merge({ avatar });
}

export async function clearAvatar() {
  await profile.merge({ avatar: null });
  await removeWidgetAsset('avatar.jpg');
}
```

```tsx title="widget/Avatar.tsx"
import { createWidgetStorage, Image } from '@appsent-co/react-native-widget';

export function Avatar() {
  const uri = createWidgetStorage('profile').get<string | undefined>('avatar');
  return uri ? <Image source={uri} style={{ width: 48, height: 48 }} /> : null;
}
```

For a fixed name, use `widgetAssetUri('avatar.jpg')` directly as an image
source. It constructs a reference without checking that the file exists.
Use `await getWidgetAsset('avatar.jpg')` in the app to resolve the current
`file://` URI or `null`. Store the stable name or reference across launches.
Native consumers can resolve other file types with `WidgetAssets.resolve`
in Swift or Kotlin. The widget JavaScript runtime has no general file reader.

- Use an app-local `file://` URI. Android also accepts readable `content://`
  URIs. HTTP URLs must be downloaded first.
- Asset names are shared across namespaces. Use 1–128 ASCII letters, digits,
  dots, underscores or hyphens. Start with a letter or digit. Choose distinct
  names for separate accounts.
- Each nonempty file can be up to 50 MiB. The image renderer accepts up to
  10 MiB per file and downsamples images to fit the display. Prefer a resized copy.
- Saving the same name atomically replaces the previous file. On failure the
  promise rejects and the old file remains available. File operations alone
  don't request a reload. Call `reloadWidget()` if you change a file without
  updating state.
- Remove obsolete assets explicitly. A state reset or widget removal leaves
  the files in place.
