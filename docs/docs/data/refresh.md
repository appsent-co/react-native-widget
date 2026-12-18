---
title: "Refresh policies"
description: "Choose between interaction-driven updates, intervals, delays and dated requests."
---

Set `refresh` in the third argument to `registerWidget`. Omit it for a
counter driven entirely by taps or writes from the app.

```tsx
registerWidget(Weather, 'weather', {
  loader: forecast,
  refresh: { kind: 'periodic', everyMs: 30 * 60_000 },
});
```

A policy is a scheduling request. The operating system controls when the next
update actually runs. Use milliseconds for delays and Unix epoch milliseconds
for absolute dates.

| Policy | WidgetKit | WorkManager |
| --- | --- | --- |
| `{ kind: 'never' }` | Wait for an explicit reload. | Cancel scheduled refresh jobs. |
| `{ kind: 'after', inMs: 60000 }` | Request a new timeline after the delay. | Schedule one delayed job. |
| `{ kind: 'periodic', everyMs: 1800000 }` | Request another timeline after each interval. | Schedule periodic work with a 15-minute minimum. |
| `{ kind: 'atDates', dates: [start, end] }` | Reuse the current snapshot at each future date and reload at the end. | Schedule up to 32 distinct future jobs. |

The host reads the policy again on subsequent updates. With `after`, return
a different policy once the work is complete if another delayed request would
be unnecessary.

## What if the device is offline?

Android requires connectivity for a data-driven worker. It can show a cached
snapshot while the job waits. A new placement may display the component's
empty state. On iOS, the timeline provider can fall back to the last successful
snapshot for that configuration.

Include a last-updated label when the age of the data matters. For elapsed
time, use a [native timer](../renderer/controls.md#timers). A JavaScript
interval cannot keep the widget alive.
