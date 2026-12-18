---
title: "Buttons, links and timers"
description: "Choose a control for a stored action, a URL or a clock that ticks without a new render."
---

## Buttons

A `Button` carries a serializable action. Its children form the visible
label. Add padding to the button itself so the tappable area includes the
space around the text.

```tsx
import { Button, Text, defineAction, setWidgetStorage } from '@appsent-co/react-native-widget';

const reset = defineAction('reset', () => setWidgetStorage('count', 0));

export function ResetButton() {
  return (
    <Button action={reset()} style={{ padding: 12, backgroundColor: '#1D4ED8' }}>
      <Text style={{ color: 'white' }}>Reset counter</Text>
    </Button>
  );
}
```

A live `onPress` callback cannot cross the snapshot boundary. For an on/off
control, use a [button backed by a stored boolean](../data/actions.md#switch-a-setting).
The package exports `Toggle`, but the current native renderers do not wire it
to an interactive switch.

## Links

Use `Link` to open a URL directly. Register your app's URL scheme or universal
link separately, then try the URL with the app closed.

```tsx
import { Link, Text } from '@appsent-co/react-native-widget';

export function DetailsLink() {
  return <Link url="myapp://tasks/today"><Text>Open today's tasks</Text></Link>;
}
```

A link delegates navigation to the operating system. Use a button when the
tap should run widget JavaScript.

## Timers

Pass one absolute timestamp in **milliseconds since the Unix epoch**. Use
`to` for a countdown or `from` for elapsed time.

```tsx
import { Timer } from '@appsent-co/react-native-widget';

export function TimeLeft({ deadline }: { deadline: number }) {
  return <Timer to={deadline} style={{ fontSize: 22 }} />;
}
```

Store the deadline when a session starts. Computing `Date.now() + duration`
on every render would restart the countdown on every refresh.

SwiftUI timer text and Android Chronometer update their own digits.
Reaching zero does not invoke an action. To change the rest of the layout,
request a [refresh](../data/refresh.md) and check the deadline on render.
