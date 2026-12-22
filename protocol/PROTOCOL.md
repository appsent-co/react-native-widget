# Widget host protocol

Each update produces a serialized React tree that WidgetKit or RemoteViews can
display after Hermes exits. The [C++ dispatcher](../packages/react-native-widget/native/host-core/src/Dispatcher.cpp)
owns the runtime for the duration of an update or action.

1. Native creates a runtime, installs host services and evaluates the embedded
   widget bundle. Importing [`/headless`](../packages/react-native-widget/src/headless.ts)
   installs the JS entry points. Top-level declarations register components,
   loaders and actions by name.
2. For a data-driven update, native calls `load` once and waits for the result.
   It then calls `render` synchronously for each requested variant. iOS can
   request light and dark trees. Android can request multiple sizes. Variants
   share loaded data and can have different render options.
3. Native reads `getPolicy` in the same runtime and hands the snapshot and
   policy to the platform adapter. An interaction can start a separate runtime
   to call `invokeAction`, persist the result and request an update.

Calls within a runtime must be sequential. Render context and storage belong to
the current call. Treat module variables as temporary.

## JavaScript interface

`globalThis.__RNWidget` is the single widget-specific bridge. C++ installs
`__RNWidget.host` before bundle evaluation. JS adds `__RNWidget.runtime` to
the same object. Importing the library outside this host creates no widget global.
[Bridge types](../packages/react-native-widget/src/runtime/bridge.ts) and
[registration](../packages/react-native-widget/src/runtime/abi.ts) define the
contract. Widget authors use the package exports directly.

```ts
interface Host {
  layout(input: YogaLayoutInput): Frame[]
  supportsTextMeasurement: boolean
  fetch?(url: string, optionsJson: string): Promise<string>
}

interface Runtime {
  render(propsJson: string, optsJson?: string, storageJson?: string,
         dataJson?: string): { treeJson: string, error: string | null }
  load(widgetName: string, ctxJson?: string): Promise<string>
  invokeAction(name: string, paramsJson?: string, storageJson?: string): string | Promise<string>
  getPolicy(widgetName: string): string
}
```

`host.layout` and `runtime.render` exchange ordinary JSI objects. Each `*Json`
value is a JSON string. `load`, `invokeAction` and `getPolicy` return encoded
JSON, directly or through a promise. A standalone JS host may omit layout
capabilities or supply a synchronous fetch stub.

[Native initialization](../packages/react-native-widget/native/host-core/src/HostGlobals.cpp)
also installs `globalThis.console` with `log`, `info`, `warn` and `error`.
JS formats multiple arguments, stacks and circular references for the native
logger. `queueMicrotask` and `setTimeout` enqueue promise jobs. The delay is
ignored, clearing a timeout has no effect and intervals never fire. Use a
refresh policy or `Timer` for time-based updates.

**Bundle compatibility.** Build and embed the widget bundle with the matching
native host. Apply `patchHermesInterop` after esbuild. When using `widget.hbc`,
regenerate it with a compatible Hermes compiler or remove it before staging
new source. Debug builds read `rnw-dev-v3/<install>/widget.bundle.js` only for the
current installation. The first successful Metro poll stages the current bundle
and requests a reload. Without a current override, the embedded bundle wins.

## Render inputs and results

`registerWidget(Component, name, { loader, refresh })` associates the component
and its options with one name. A later registration replaces that entry.
The name defaults to `"default"`. It must match the native provider's configured
widget name.

`runtime.render` receives component props, options and a storage snapshot.
A load followed by render adds a fourth argument containing the loaded value.
Missing, malformed or non-object JSON in object arguments becomes `{}`.
Arrays are valid loaded values but invalid as props, options or storage.

| Render option | Meaning and fallback |
| --- | --- |
| `widget` | Registered component name, default `"default"` |
| `width`, `height` | Finite cell dimensions in points or dp. Native truncates fractions. Layout requires both. |
| `colorScheme` | `"light"` or `"dark"`, default `"light"` |
| `fontScale` | Positive finite text scale, default `1` |
| `family` | Trimmed, nonempty family name such as `"systemMedium"` or `"accessoryInline"` |
| `config` | Per-instance configuration object. Native omits empty or malformed configuration. |

`useWidgetContext()` exposes the render options. `useColorScheme()`,
`useWidgetFamily()` and `useWidgetConfig()` read individual values. The config
hook defaults to `{}`. Explicit host values for `colorScheme`, `family` and
`config` also fill missing component props. Props with those names take
precedence in the component without changing what the hooks return.

Valid `dataJson` overrides `props.data`, including an explicit `"null"` string.
An omitted, empty or invalid argument leaves `props.data` alone. The native
loader passes an empty string when its result contains no usable data.

| Entry point | Result |
| --- | --- |
| `renderWidgetOnce(element)` | In-memory `SerializedNode[]` before layout |
| `renderRegisteredWidget(propsJson, optsJson?, storageJson?, dataJson?, layout?)` | String encoding the array. Standalone callers can pass `{ engine, supportsTextMeasurement }` as the fifth argument. Font scale comes from `optsJson`. |
| `runtime.render(...)` | Object containing the same `treeJson` string and `error`, which is `null` on success |

An unknown widget or a rendering, layout or serialization exception produces a
small `View` containing a `Text` error message without layout frames. The bridge
returns the diagnostic in `error` alongside the tree. Native can keep the last
successful snapshot, even when the error card itself is valid JSON.

## Loading data and handling actions

[`defineLoader(name, fn)`](../packages/react-native-widget/src/authoring/registry/loader.ts)
returns the loader name to use in `registerWidget`. `runtime.load` looks it up
by **widget name**. The loader receives `ctx.props` and `ctx.storage`
(default `{}`), `ctx.widget` (default `""`) and the optional dimensions,
appearance, family and config supplied in `ctxJson`. Render-time appearance
defaults do not fill missing loader fields.

[`defineAction(name, handler)`](../packages/react-native-widget/src/authoring/registry/actions.ts)
returns a factory for `{ name, params }`, with `params` defaulting to `{}`.
The tap handler receives the decoded params. It may return directly or resolve
a promise. Both loaders and actions must return JSON-serializable values.

| Operation | Decoded success | Decoded failure |
| --- | --- | --- |
| `load` | `{ ok: true, data }` | `{ ok: false, error }` |
| `invokeAction` | `{ ok: true, result, state? }` | `{ ok: false, error }` |

- An absent loader binding, including an unknown widget, resolves successfully
  with `data: null`. A binding to a missing loader fails. Unknown actions fail.
- An undefined return value becomes `null`. Throws, rejections and serialization
  errors produce a failure with a message string. Native forwards only non-null
  successful loader data into render.
- Each call starts with a storage snapshot. `getWidgetStorage(key, fallback)`
  returns the fallback for an absent key and preserves stored `null`, `false`
  and `0`. `setWidgetStorage` changes the current snapshot.
- Only a successful action that wrote storage returns `state`. It contains the
  full updated object after the handler settles, including writes after an
  `await`. Native persists those changes. Writes during load or render are
  discarded.

### Namespaces and managed assets

The storage ABI stays a single JSON object. Scoped APIs construct top-level
keys by concatenating `@rnw/1/`, `JSON.stringify([widget, instanceId ?? null])`,
`/` and the user key. The namespace depends on the supplied identifiers, never
on the reload target. Native code treats the encoded key as opaque. Action
commits apply only the top-level differences from their starting snapshot.

Managed images use `widget-asset://<name>` as the existing Image source URI.
The renderer resolves the name in the native `rnw-assets` directory. File
bytes and absolute container paths stay outside the Hermes payload.

### Network requests

Loaders and async actions can `await fetch(url, init)`. Keep component rendering
synchronous. The [fetch adapter](../packages/react-native-widget/src/runtime/fetch.ts)
installs `fetch` when `host.fetch` is available and a global implementation is
absent. Options include `method` (default `GET`), a string-valued `headers`
object (default `{}`) and an optional string `body`.

Native uses URLSession on iOS and OkHttp on Android. The promise resolves to
JSON encoding `{ ok: true, status, statusText?, headers, body }` or
`{ ok: false, error }`. Headers use lowercase keys. Android supplies
`statusText` and iOS defaults to `""`. `text()` resolves the body and `json()` rejects
invalid JSON. A transport failure, an error string or invalid envelope JSON
rejects `fetch`. **Check `response.status` for HTTP errors.** A successfully
received non-2xx response can carry `ok: true`.

The host accepts text or JSON responses up to 256 KiB. It permits 16 requests
per runtime and two in flight at once. The [async pump](../packages/react-native-widget/native/host-core/src/Pump.cpp)
processes HTTP completions and microtasks until settlement or the deadline.
The platform adapters default to 8 seconds on iOS and 20 seconds on Android
for loaders, and 8 seconds on both platforms for actions. The deadline limits asynchronous
waiting. Synchronous JS must still return control.

## Snapshot format

The top level is an ordered array, possibly empty. The
[serialized node types](../packages/react-native-widget/src/reconciler/types.ts)
use a discriminated union.

```ts
type Frame = { left: number, top: number, width: number, height: number }
type SerializedNode =
  | { tag: number, kind: 'element', type: string, props: Record<string, unknown>,
      children: SerializedNode[], layout?: Frame }
  | { tag: number, kind: 'text', text: string, layout?: Frame }
```

Tags start at 1 in creation order for each render. Use them only within that
snapshot. Element children live in `children`. The serializer warns and drops
direct function props. All remaining props must be serializable.

| Element | Wire behavior |
| --- | --- |
| `View` | Container with an optional `style` object and ordered children |
| `Text` | Concatenates descendant text for measurement. Supports `numberOfLines` and `ellipsizeMode`. |
| `Button` | Tappable container carrying an `action` descriptor |
| `Toggle` | Carries a boolean `value` and an `action`. Neither native renderer wires this to a switch yet. Use a `Button` with a stored boolean for interaction. |
| `Link` | Opens `url` directly |
| `Timer` | One epoch-millisecond endpoint, `to` for countdown or `from` for elapsed time. SwiftUI timer text and Android Chronometer update without another JS render. |
| `Image` | Leaf with `source: { uri, width?, height?, scale? }`. A string source is normalized to `{ uri }`. |

Imported PNG, JPEG, GIF and WebP assets become data URIs with intrinsic pixel
dimensions. Display size is pixels divided by scale (default 1). Explicit style
dimensions win. Local `file://` URIs must be accessible to the widget. Android
also accepts `content://` URIs. Image decoding does no network I/O.
`resizeMode` accepts `cover` (default), `contain`, `stretch` or `center`. On
iOS 18+, `accentable` opts an element into the accent group and
`widgetAccentedRenderingMode` controls how an image is tinted.

### Color normalization

[JS resolves colors](../packages/react-native-widget/src/reconciler/resolveStyle.ts)
before serialization. It handles `color`, `backgroundColor`, `borderColor`,
individual top/right/bottom/left border colors, `tintColor` and `shadowColor`.
The native adapters determine which visual styles each element paints.

Inputs include `#RGB`, `#RGBA`, `#RRGGBB`, `#RRGGBBAA`, comma-separated
`rgb()` or `rgba()` and supported named sRGB colors. `transparent` and `clear`
mean transparent black. Invalid colors are omitted. The wire form is
`rgba(r,g,b,a)` with integer channels clamped to 0–255 and alpha clamped to
0–1 and rounded to three decimals. Hex alpha is last, so `#FF000080` becomes
`rgba(255,0,0,0.502)`. See the [color fixtures](fixtures/colors.json).

## Layout

[`computeLayout`](../packages/react-native-widget/src/layout/index.ts) builds
a flat [Yoga input](../packages/react-native-widget/src/layout/types.ts) for
`host.layout`. The input is `{ root, width, height, nodes }`. A synthetic
column at index 0 occupies the widget cell. Each node carries
`{ style, children, textMeasure? }`, where children are node indices. The returned
array contains one `Frame` per input index, including the synthetic root.
Frames are in points or dp relative to the parent's border-box origin and
already include the effect of padding. JS attaches frames to the corresponding
snapshot nodes and omits the synthetic root. Missing dimensions or engine
leave `layout` absent.

`Text`, raw text, `Timer` and `Image` are layout leaves. Text inside a `Text`
element remains in the snapshot without its own frame. Timers reserve room for
`00:00:00`. When `supportsTextMeasurement` is true, `textMeasure` passes
`text`, `fontSize` and optional `fontWeight`, `lineHeight`, `numberOfLines`
and `fontScale` to the native CoreText or StaticLayout callback.

The [fallback estimator](../packages/react-native-widget/src/layout/measureText.ts)
uses a default font size of 14. For scaled font size `s`, it estimates width
as `ceil(longestLineLength × s × 0.55)` and height as
`ceil(lineCount × s × 1.3)`, counting explicit newlines only. Explicit
dimensions take precedence.

The [style mapper](../packages/react-native-widget/src/layout/style.ts)
passes dimensions, min/max constraints, aspect ratio, flex properties,
alignment, wrap, position, display, margin, padding and gaps to Yoga. Lengths
use finite numbers, percentage strings or `auto` where supported. Min/max
constraints have no auto setter. A positive `flex: n` sets grow to `n`, shrink
to 1 and basis to 0. Explicit longhands win. Specific edges override axis and
all-edge shorthands. Row and column gaps override `gap`.

The [style enums](../packages/react-native-widget/src/layout/yogaEnums.ts)
and the executor’s edge and gutter indices must match Yoga. Values in each
row start at zero and increase from left to right.

| Enum | Ordered values |
| --- | --- |
| FlexDirection | Column, ColumnReverse, Row, RowReverse |
| Justify | FlexStart, Center, FlexEnd, SpaceBetween, SpaceAround, SpaceEvenly |
| Align | Auto, FlexStart, Center, FlexEnd, Stretch, Baseline, SpaceBetween, SpaceAround, SpaceEvenly |
| Wrap | NoWrap, Wrap, WrapReverse |
| PositionType | Static, Relative, Absolute |
| Display | Flex, None |
| Edge | Left, Top, Right, Bottom, Start, End, Horizontal, Vertical, All |
| Gutter | Column, Row, All |

## Refresh policies

`runtime.getPolicy(widgetName)` returns the registered policy as JSON. The
default for an omitted policy or unknown name is `{ kind: "never" }`. The OS
controls actual delivery times.

| Policy | [WidgetKit](../packages/react-native-widget/ios/Sources/RNWidget/RefreshPolicy+Timeline.swift) | [Android WorkManager](../packages/react-native-widget/android/src/main/java/com/appsent/widget/RefreshScheduler.kt) |
| --- | --- | --- |
| `{ kind: "never" }` | `.never` | No scheduled work |
| `{ kind: "after", inMs }` | `.after` the requested delay | One delayed job |
| `{ kind: "periodic", everyMs }` | Rolling `.after` on each timeline | Periodic work with a 15-minute minimum interval |
| `{ kind: "atDates", dates }` | Same snapshot now and at sorted future dates (epoch ms), then `.atEnd` | Up to 32 distinct future one-time jobs |

## Conformance

Run `pnpm build:pkg` followed by `pnpm conformance` from the workspace root.
The [conformance suite](../test/conformance.test.mjs) compares output against
[fixtures](fixtures/), using the [Node Yoga executor](../test/yogaExecutorNode.mjs)
for layout. For an intentional contract change, review the output of
[the fixture generator](../scripts/generate-fixtures.mjs) together with the
JS and native changes.
