---
title: "Your first widget"
description: "Build a counter that saves its value between taps and works when the app is closed."
---

Finish [installation](./installation.md) first. This example uses the
`counter` entry in your Expo config. You will add two files at the app root.

## 1. Write the counter

```tsx title="widget/index.tsx"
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

Import `registerWidget` from `/headless`. This initializes the bridge that
the native host calls. Import primitives from the main package. Keep
`react-native` and `@appsent-co/react-native-widget/app` in the main app.

`increment()` produces a small object with the handler's name and parameters.
The handler runs only when someone taps the button. It reads the saved value
at that moment, so a later tap sees the result of the previous one.

## 2. Bundle the entry

Save this script next to your app's `package.json`.

```js title="build-widget.mjs"
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';
import {
  bundleOptions, patchHermesInterop, compileWidgetHbc,
} from '@appsent-co/react-native-widget/bundler';

const js = 'widget/dist/widget.bundle.js';
const hbc = 'widget/dist/widget.hbc';
const result = await build(bundleOptions({
  entry: 'widget/index.tsx', outfile: js, write: false,
}));
mkdirSync('widget/dist', { recursive: true });
rmSync(hbc, { force: true });
writeFileSync(js, patchHermesInterop(result.outputFiles[0].text));
if (process.argv.includes('--hbc')) compileWidgetHbc(js, hbc);
```

`bundleOptions` supplies the JSX and image transforms. `patchHermesInterop`
adapts the bundle for Hermes. The script removes stale bytecode before writing
the new files because native hosts prefer `widget.hbc` to JavaScript.

## 3. Generate and run

```sh
node build-widget.mjs --hbc
npx expo prebuild
```

Verify that `widget/dist` contains both `widget.bundle.js` and `widget.hbc`.
Choose one platform to launch.

```sh
npx expo run:ios
# Or
npx expo run:android
```

On iOS, open the app once and add Counter from the home screen widget gallery.
On Android, open the launcher's widget picker and drag Counter onto the home
screen. The widget appears under your app's name.

## 4. Test a real interaction

Close the app and tap **+1** twice. After the system refreshes, the label
should read **Count: 2**. Open the app and run this code from an app event,
such as the completion of a sync.

```ts
import { mergeWidgetState } from '@appsent-co/react-native-widget/app';

mergeWidgetState({ count: 5 });
```

The next snapshot reads **Count: 5**. A subsequent tap should produce **Count: 6**.

If the value stays at zero, check [the shared container and action registration](../development/troubleshooting.md).
For faster edits, [connect Metro](../development/metro.md). For another entry,
see [Multiple widgets](./multiple-widgets.md).
