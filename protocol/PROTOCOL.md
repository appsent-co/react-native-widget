# `@appsent-co/react-native-widget` — Wire Format & `__RNW_*` ABI (as it exists today)

> This document records the **current behavior** of the widget wire format and the
> `__RNW_*` host ABI exactly as implemented on **2026-06-14** — it is *not* the
> aspirational rebuild spec. Every claim is checkable against a source `file:line`
> or against a golden fixture under [`protocol/fixtures/`](./fixtures), all of
> which are produced by [`scripts/generate-fixtures.mjs`](../scripts/generate-fixtures.mjs)
> by executing the **real** code (the sole exception is `fixtures/colors.json`,
> transcribed from native Swift/Kotlin source and marked `_runtimeGenerated:false`
> because no JVM/SwiftUI runtime is available under Node). The lightweight-contract
> rationale — why this is a hand-maintained doc plus runtime-captured fixtures and
> **not** a codegen pipeline — lives in
> [`docs/rebuild/01-folder-tree.md`](../docs/rebuild/01-folder-tree.md).

---

## Table of contents

1. [Glossary & conventions](#1-glossary--conventions)
2. [Wire format: `SerializedNode` tree](#2-wire-format-serializednode-tree)
3. [Wire format: `Frame` (layout)](#3-wire-format-frame-layout)
4. [Style + color grammar (3 layers)](#4-style--color-grammar-3-layers)
5. [Yoga layout IR + enums + text measurement](#5-yoga-layout-ir--enums--text-measurement)
6. [Envelopes: Invoke / Load / Fetch](#6-envelopes-invoke--load--fetch)
7. [WidgetStorage snapshot protocol](#7-widgetstorage-snapshot-protocol)
8. [RefreshPolicy](#8-refreshpolicy)
9. [The `__RNW_*` ABI (both directions)](#9-the-__rnw_-abi-both-directions)
10. [Known divergences & gaps (today)](#10-known-divergences--gaps-today)

---

## 1. Glossary & conventions

| Term | Meaning |
|---|---|
| **dp** | density-independent points; the unit of all widths/heights/frames. |
| **Outbound** | native host **calls** a JS global (`__RNW_WIDGET_RENDER`, `__RNW_ACTIONS.invoke`, `__RNW_LOAD`, `__RNW_WIDGET_POLICY`). |
| **Inbound** | host **provides** a global the JS bundle **consumes** (`__RNW_YOGA_LAYOUT`, `__RNW_FETCH`, `__RNW_log`, scheduling globals). |
| **Bare array** | a top-level JSON `[...]` (no `{ok,...}` wrapper). Only `__RNW_WIDGET_RENDER` returns this. |
| **Envelope** | a `{ ok, ... }` object. `__RNW_ACTIONS.invoke` / `__RNW_LOAD` / `__RNW_FETCH` use envelopes. |

All `__RNW_*` outbound entries are `string -> string` (or `-> Promise<string>`); the
JS never touches a host API directly, so the same bundle runs under Android Hermes
and the iOS host unchanged (`src/headless.ts:21-23`).

---

## 2. Wire format: `SerializedNode` tree

The runtime-independent JSON the native adapters consume. It is the
`.map(serializeNode)` of the container's **top-level children** — the render entry
returns `SerializedNode[]` (**a bare array**, never a single root node).

### `SerializedNode` (union) — `src/types.ts:75`

```ts
type SerializedNode = SerializedElement | SerializedText; // discriminated by `kind`
```

### `SerializedElement` — `src/types.ts:57-66`, produced in `src/serialize.ts:44-51`

```ts
interface SerializedElement {
  tag: number;             // per-render integer identity, DFS create order, resets to 1 each render
  kind: 'element';
  type: string;            // reconciler element type: 'View' | 'Text' | 'Button' | 'Link' | 'Toggle' | 'Timer' | 'Image'
  props: Record<string, unknown>;
  children: SerializedNode[];
  layout?: Frame;          // NOT set by the serializer; mutated on later by the layout pass
}
```

**Field emission order** (matters for byte-for-byte snapshots): `tag, kind, type,
props, children` (`src/serialize.ts:44-51`). `layout` is appended **last** by the
layout pass when present (`src/layout/index.ts:111`), and is **absent entirely**
otherwise.

### `SerializedText` — `src/types.ts:68-73`, produced in `src/serialize.ts:41-42`

```ts
interface SerializedText {
  tag: number;
  kind: 'text';
  text: string;
  layout?: Frame;          // declared, but rarely populated — see note below
}
```

A text node is a **leaf**: no `children`, no `type`/`props`. String/number JSX
children of `<Text>` become these (text content is never inlined into a parent's
props). Emission order: `tag, kind, text`.

### `tag` semantics

`tag` is **per-render ephemeral identity** — it resets to `1` and is allocated in
DFS create order each render, so output is deterministic. It is explicitly **not a
layout key** on the native side (`src/registerWidget.ts:82` "the adapter doesn't
lay out by tag"). The hardcoded error-card tags (`1,2,3`) overlap with normal
render tags; that is fine because tags are never correlated across calls. (Note in
`fixtures/nodes/sample.json` the root `View` carries `tag:11` while its first child
`Text` is `tag:2` — DFS create order, not pre-order numbering.)

### `props` serialization (function-drop) — `src/serialize.ts:19-38`

`serializeProps(type, props)` iterates own keys; if a value is a **function** it
emits `console.warn('[react-native-widget] <${type}> prop "${key}" is a function
and was dropped …')` and **skips** the key. Everything else is copied through
**verbatim** (deep structure preserved, no transform). `children` is already
stripped earlier at create/update time so it never reaches `serializeProps`. The
`style` object passes through **unchanged** (open `Record<string,unknown>`, *not*
validated/normalized here). On `Button`/`Toggle`, the `action` prop is an
`ActionDescriptor` plain-data object and survives serialization; `Link.url:string`
and `Toggle.value:boolean` likewise survive.

### `ActionDescriptor` (embedded in `props.action`) — `src/actions.ts:17-20`

```ts
interface ActionDescriptor { name: string; params: Record<string, unknown>; }
```

The factory (`src/actions.ts:39-45`) returns `(params = {}) => ({ name, params })`
— `params` defaults to `{}` when omitted. This is the **only** action data carried
in the tree (there are no live callbacks). e.g. `SampleWidget`'s
`increment({amount:1})` serializes as `props.action = { name:'increment',
params:{amount:1} }` — see `fixtures/nodes/sample.json` (the `Button` node, `tag:10`).

### `Timer` node (self-ticking clock leaf) — `packages/authoring/components/Timer.tsx`

```ts
// type: 'Timer'; PURE serializable leaf (no callbacks, no children)
interface TimerProps { to?: number; from?: number; style?: Style; } // to/from = epoch ms
```

A `Timer` is the **one** node that updates on screen **WITHOUT** a Hermes reload, a
new timeline entry, or any refresh budget — it is the **self-ticking** counterpart
to the (push/policy) reload axis (§8). Exactly one endpoint is meaningful:

- `to` — **COUNTDOWN** target (epoch ms): renders the time remaining until `to`.
- `from` — **COUNT-UP** origin (epoch ms): renders the elapsed time since `from`.

`to`/`from` are **top-level numeric props** (NOT inside `style`), so `serializeProps`
carries them through verbatim (only the `style` key is color-resolved). It serializes
as `{type:'Timer', props:{to?|from?, style?}, children:[]}`.

**Layout:** a Timer is treated as a **measured text-leaf** (`isTextLeaf` includes
`'Timer'`, `packages/layout/index.ts`). Its on-screen digits are dynamic, so there is
no static string to measure; the layout pass measures a fixed placeholder
(`'00:00:00'`) so the leaf gets a `layout` `Frame` like any `Text`. Explicit
`style.width`/`height` still override.

**Native mapping (self-updating, NO reload — §8/§10):**

- **iOS** (`ios/Sources/RNWidget/WidgetTreeView.swift`, `timerLeaf`): `to` →
  `Text(timerInterval: now...toDate, countsDown: true)`; `from` →
  `Text(fromDate, style:.timer)`. WidgetKit re-renders the digits every second on its
  own — no `TimelineProvider` call. Applies `style.fontSize`/`color` like `textLeaf`
  and the node's `layout` frame via `placed(_)`.
- **Android** (`android/.../WidgetRenderer.kt`, `buildTimer` + `res/layout/rnw_timer.xml`):
  a `Chronometer`. Epoch endpoints are converted into `SystemClock.elapsedRealtime`
  units: `to` → `setChronometer(base = elapsedRealtime + (to − now), started=true)` +
  `setChronometerCountDown(true)`; `from` → `setChronometer(base = elapsedRealtime −
  (now − from), started=true)`. The launcher ticks it with no app/Hermes involvement.

Wire shape: [`fixtures/nodes/timer.json`](./fixtures/nodes/timer.json).

### `Image` node (static image leaf) — `packages/authoring/components/Image.tsx`

```ts
// type: 'Image'; PURE serializable leaf (no callbacks, no children)
interface ImageProps {
  source: { uri: string; width?: number; height?: number; scale?: number } | string;
  resizeMode?: 'cover' | 'contain' | 'stretch' | 'center'; // default 'cover'
  style?: Style;
}
```

An `Image` is a **static** image leaf — the RN `Image`. It serializes to a pure
data node `{type:'Image', props:{source, resizeMode?, style?}, children:[]}`;
`source`/`resizeMode` are plain data, so `serializeProps` carries them through
**verbatim** (only the `style` key is color-resolved — see §4.1).

**`source` is an OBJECT** (the locked wire contract — all platforms agree
byte-for-byte):

- `uri` — a data URI (`data:image/png;base64,…`) for a bundled asset, or any URL
  string.
- `width` / `height` — the image's **intrinsic pixel** dimensions.
- `scale` — asset scale: `1` (default), `2` for `@2x`, `3` for `@3x`.
- **Display size in dp** = `width/scale` × `height/scale` (RN convention), unless
  `style.width`/`height` overrides.

A bare **string** source is also accepted and normalized to `{ uri: string }`; with
no intrinsic dims the layout pass then falls back to the style size (or `0`).

**Standard JS image import.** `import logo from './logo.png'` yields the `source`
OBJECT `{ uri:'data:…;base64,…', width, height, scale }`. This is produced by the
esbuild **image-asset plugin** (`imageAssetPlugin()` in
`scripts/build-widget-bundle.mjs`, wired into `bundleOptions()` so the root build,
the example build, the headless test, conformance, and the fixture generator ALL
share it identically). `onResolve` claims `.png/.jpg/.jpeg/.gif/.webp`; `onLoad`
reads the bytes, parses the **intrinsic** dimensions straight from the header
(`imageDimensions`), and emits the data-URI source object. (The
[`image.json`](./fixtures/nodes/image.json) fixture uses an **inline** data-URI
object instead, so it is self-contained and does not depend on the import.)

**Layout:** an Image is a **measured LEAF** (`isImageLeaf`, no Yoga children;
`packages/layout/index.ts`). Its basis size is the source **display size**
(`width/scale` × `height/scale`), but an explicit `<Image style>` `width`/`height`
**wins** (a bare-string source has no intrinsic dims → basis stays undefined and the
style, or `0`, decides). Unlike `Text` (left `wrap_content`), natives apply the
computed Yoga frame as the image view's **EXPLICIT** width/height.

**Native mapping (paints decoded bytes into the frame):**

- **iOS**: a SwiftUI `Image` decoded from the data-URI bytes, the `layout` frame
  applied as an explicit width/height with `.aspectRatio`/`.scaledToFill` chosen
  from `resizeMode`.
- **Android**: an `ImageView` inside the RemoteViews tree, the bitmap set from the
  data-URI bytes and `scaleType` chosen from `resizeMode`.

Wire shape: [`fixtures/nodes/image.json`](./fixtures/nodes/image.json).

### `renderRegisteredWidget` return shape — `src/registerWidget.ts:142-180`

```ts
renderRegisteredWidget(propsJson, optsJson?, storageJson?, dataJson?): string
// returns JSON.stringify(SerializedNode[]) — ALWAYS a top-level array, never a single object
```

Wired as `globalThis.__RNW_WIDGET_RENDER` in `src/headless.ts:52-57`.

- **Happy path**: `JSON.stringify(tree)` where `tree = renderWidgetOnce(...)`, the
  bare `SerializedNode[]` (`src/registerWidget.ts:169-173`).
- **Error paths ALSO return a bare array**: `errorTree(message)`
  (`src/registerWidget.ts:83-101`) is a fixed single-`View`-with-`Text`-child array
  with tags `1/2/3`, outer style `{padding:12, backgroundColor:'#7F1D1D'}`, inner
  style `{color:'#FECACA', fontSize:12}`. Returned when (a) no widget is registered
  for the requested name (`:157-165`), or (b) the render threw (`:174-179`, message
  `Render error: ${msg}`). **Never throws.**
- The error card is built **without** a layout pass, so its nodes carry **no
  `layout` field even when a cell size was provided**.
- Input plumbing: `storageJson` → `loadStorageSnapshot` (read synchronously via
  `getWidgetStorage`); `propsJson` → parsed and spread as component props;
  `dataJson` → parsed (any JSON value) and, when not `undefined`, injected as the
  `data` prop (`componentProps = {...props, data}`, `:168`); `optsJson` →
  `{width?, height?, widget?}` selecting the registered widget (default
  `DEFAULT_WIDGET = 'default'`, `:22`).

### `renderWidgetOnce` (pre-layout tree producer) — `src/render.ts:66-85`

Produces the **layout-free** tree (tags start at 1, deterministic). Layout frames
are added **afterward** by `computeLayout` in `renderRegisteredWidget`, never here.

### Fixtures

| Fixture | What it captures |
|---|---|
| [`fixtures/nodes/sample.json`](./fixtures/nodes/sample.json) | `SampleWidget` ('default') at 300×200, empty storage → count `0`. Nested `View>Text` / `View(row)>Text+Text` / `Button>Text`, the Button's `action` descriptor, style passthrough, Yoga `layout` on every **element** node. |
| [`fixtures/nodes/sample-no-layout.json`](./fixtures/nodes/sample-no-layout.json) | Same tree, **opts omit width/height** → `computeLayout` skipped → every node lacks `layout`. Proves layout is an additive post-pass. |
| [`fixtures/nodes/weather.json`](./fixtures/nodes/weather.json) | `WeatherWidget` at 300×200 with `data={city:'Paris',tempF:68,summary:'Sunny'}` → temp text `'68°'`. |
| [`fixtures/nodes/weather-placeholder.json`](./fixtures/nodes/weather-placeholder.json) | `WeatherWidget` with no data → `View>Text('Loading weather…')` placeholder. |
| [`fixtures/nodes/error-unknown-widget.json`](./fixtures/nodes/error-unknown-widget.json) | Unknown widget name → fixed `errorTree` array (tags 1/2/3, `#7F1D1D`/`#FECACA`), **no `layout`** despite a 300×200 cell. |
| [`fixtures/nodes/timer.json`](./fixtures/nodes/timer.json) | `View` with a **COUNTDOWN** `Timer` (`props.to`) + a **COUNT-UP** `Timer` (`props.from`) at 300×200. Self-ticking leaf: `type:'Timer'`, epoch-ms endpoints as top-level props, measured-leaf `layout`. Maps to iOS `Text(timerInterval:)`/`.timer` + Android `Chronometer` with **NO reload** (§8/§10). |
| [`fixtures/nodes/image.json`](./fixtures/nodes/image.json) | `View` with a static `Image` leaf at 300×200. `type:'Image'`, `source` = the LOCKED object `{uri:'data:image/png;base64,…' (the canonical 16×16 PNG), width:16, height:16, scale:1}`, `resizeMode:'cover'`. Measured leaf whose 16×16 display size is **overridden** by `style {width:48,height:48}` → `layout` 48×48 (the EXPLICIT view size both natives paint into). `source`/`resizeMode` pass through serialization untouched. |
| [`fixtures/abi/render-default-basic.json`](./fixtures/abi/render-default-basic.json) | 3-arg `__RNW_WIDGET_RENDER` round-trip (`greeting` threads through, count read from storage `9`). |
| [`fixtures/abi/render-with-data-4arg.json`](./fixtures/abi/render-with-data-4arg.json) | 4-arg load+render path (`dataJson` → `data` prop). |

> **Text-leaf `layout` reality:** `layout?` is declared on `SerializedText`
> (`src/types.ts:72`), but the layout pass attaches a frame to a text node **only**
> when it is visited as its own IR leaf. Text that is the child of a `<Text>`
> element is folded into the parent `Text`'s measured leaf (`isTextLeaf` treats
> element type `'Text'` as the leaf and `textOf` concatenates children;
> `src/layout/index.ts:25-34, 80-90`), so the inner `kind:'text'` child gets **no**
> frame. Observe in `fixtures/nodes/sample.json`: every `Text` **element** has a
> `layout`; none of the inner `kind:'text'` nodes do.

---

## 3. Wire format: `Frame` (layout)

### `Frame` — `src/layout/types.ts:78-83`

```ts
interface Frame { left: number; top: number; width: number; height: number; } // dp
```

A computed dp frame **relative to the parent's border-box origin** (Yoga bakes
parent padding into child `top`/`left`). Built from `node.getComputedLayout()`.

**Where/how attached** (`src/registerWidget.ts:170-172` → `src/layout/index.ts`):
`computeLayout(tree, opts.width, opts.height)` runs **only** when both `opts.width`
**and** `opts.height` are numbers. It builds a neutral Yoga IR (a synthetic
`FlexDirection.Column` root sized to the cell), calls `globalThis.__RNW_YOGA_LAYOUT`,
then mutates each node in place: `if (ref && frame) ref.layout = frame`
(`src/layout/index.ts:108-112`).

- `layout` is **entirely ABSENT** (not `null`) on every node when (a) no
  `width`+`height` were passed, or (b) `__RNW_YOGA_LAYOUT` is not installed
  (`computeLayout` warns once and no-ops, `src/layout/index.ts:52-63`). The native
  adapters must treat **missing `layout`** as "fall back to style-based sizing"
  (`src/layout/index.ts:6-7`).
- **Error cards are never run through `computeLayout`** → their nodes never carry
  `layout` even when a cell size was passed (by design).

Demonstrated in `fixtures/nodes/sample.json` (frames present) vs
`fixtures/nodes/sample-no-layout.json` (frames absent) vs
`fixtures/nodes/error-unknown-widget.json` (frames absent despite a cell size).

---

## 4. Style + color grammar (color RESOLVED IN JS)

There is **no typed style schema** today. `Style` is an **open record**
(`packages/reconciler/types.ts`); `CommonProps.style?: Style`. The JS layer
interprets the **layout** subset (Yoga, §5) AND — as of Phase 2c — **resolves
every color-valued style key to ONE canonical form before serialization**, so
the natives no longer re-derive color independently. This deleted a whole class
of drift at the source (the §10 items 1-6 divergences are RESOLVED).

### 4.0 Canonical color form (Phase 2c)

`packages/reconciler/resolveStyle.ts` resolves **all** color inputs (hex, named,
shorthand, functional) to the single canonical string:

```
rgba(r,g,b,a)   // r,g,b integers 0-255 ; a float 0-1   e.g. "rgba(255,0,0,0.502)"
```

`resolveStyle(style)` rewrites the color-valued keys (`backgroundColor`, `color`,
`borderColor`, `borderTopColor`/`…Right`/`…Bottom`/`…Left`, `tintColor`,
`shadowColor`) to this form and leaves every other key untouched. It is called
from **`packages/reconciler/serialize.ts`** (on each node's `style` prop) and
from the hand-built error card in **`renderRegisteredWidget.ts`** — so the whole
`SerializedNode` tree that crosses to native carries canonical colors only.

**Resolution rules (the ONE implementation):**
- `#RGB` / `#RGBA` short-hex → each nibble doubled, then resolved.
- `#RRGGBB` → opaque.
- `#RRGGBBAA` → **alpha LAST** (React Native convention).
- `rgb(...)` / `rgba(...)` → normalised (channels clamped to 0-255, alpha to 0-1,
  alpha defaults to 1 for `rgb()`).
- Named colors → a single **sRGB** table (the UNION both platforms need): the iOS
  set `white/black/red/green/blue/gray/grey/clear/transparent` PLUS the Android
  extras `yellow/cyan/aqua/magenta/fuchsia/lime/maroon/navy/olive/purple/silver/teal/orange/pink/brown/darkgray/lightgray/…`. `transparent`/`clear` →
  `rgba(0,0,0,0)`. **No SwiftUI adaptive system colors** — all named colors are
  pure sRGB so both platforms agree byte-for-byte.
- Leading/trailing whitespace is trimmed.
- **Unknown / invalid → dropped** (the key is omitted), matching the prior
  silent-fail on both platforms (a bad color sets no color).

### 4.1 JS layout mapper is still color-blind

`styleToYoga` (`packages/layout/style.ts`) maps **only** the Yoga layout keys
(see §5). Visual/unknown keys never reach the IR — proven by
[`fixtures/styles/visual-keys-dropped.json`](./fixtures/styles/visual-keys-dropped.json):
input `{backgroundColor, color, fontSize, borderRadius, foo}` → IR `{}`.
(Color resolution happens in `resolveStyle.ts` on the serialized tree, NOT in the
layout IR — the two passes are orthogonal.)

### 4.2 Native color readers — canonical-only, IDENTICAL on both platforms

Both `Style.kt` and `Style.swift` now have **no hex/named/alpha-order parser**.
Each ships a single `parseRgba` that reads ONLY `rgba(r,g,b,a)`:

- **Android** (`android/.../Style.kt`, `Style.parseRgba`): regex `rgba(r,g,b,a)`
  → Android ARGB `Int` (`(alpha<<24)|(r<<16)|(g<<8)|b`, alpha = `round(a*255)`).
  `android.graphics.Color.parseColor` and the platform name table are **gone**.
- **iOS** (`ios/Sources/RNWidget/Style.swift`, `Style.parseRgba`): splits
  `rgba(r,g,b,a)` → `Color(.sRGB, red:r/255, green:g/255, blue:b/255, opacity:a)`.
  The hand-rolled hex parser, the `#RGB` expand, the 8-digit alpha-order switch,
  and the `namedColor` (SwiftUI-semantic) table are **gone**.

Anything not in canonical form → `null`/`nil` (no color applied). Because the
input is always pre-resolved by JS, the two readers are byte-identical.

**Keys read**: Android `WidgetRenderer.kt` reads `backgroundColor`, `color`,
`fontSize`, and `borderRadius` (Phase 3a — parity, see §10.7 item 7); iOS
`WidgetTreeView.swift` reads `backgroundColor` (`?? .clear`), `borderRadius`,
`color` (`?? .primary`), `fontSize`.

### 4.3 Color truth table (runtime-generated)

Machine-checkable in [`fixtures/colors.json`](./fixtures/colors.json), now marked
`_runtimeGenerated: true` — every row is the real `resolveColor(input)` output,
and there are **no per-platform columns** (both natives read the one canonical
form). The previously-divergent rows now all RESOLVE to a single value:

| Input | Canonical `expected` | Was divergent? |
|---|---|---|
| `#FF0000` | `rgba(255,0,0,1)` | no |
| `#00ff00` | `rgba(0,255,0,1)` | no |
| `#F00` | `rgba(255,0,0,1)` | was item 2 — RESOLVED (both expand #RGB) |
| `#FF000080` | `rgba(255,0,0,0.502)` | was item 1 (alpha order) — RESOLVED (#RRGGBBAA) |
| `#80FF0000` | `rgba(128,255,0,0)` | RESOLVED (#RRGGBBAA uniformly) |
| `white` | `rgba(255,255,255,1)` | no |
| `red` | `rgba(255,0,0,1)` | was item 6 (semantic) — RESOLVED (sRGB for both) |
| `grey` | `rgba(128,128,128,1)` | was item 4 — RESOLVED (sRGB) |
| `transparent` / `clear` | `rgba(0,0,0,0)` | was item 5 — RESOLVED (both map → clear) |
| `yellow` / `cyan` / `magenta` / `orange` / … | `rgba(255,255,0,1)` / … | was item 3 (Android-only names) — RESOLVED (union table) |
| `rgb(10, 20, 30)` | `rgba(10,20,30,1)` | n/a (new) |
| `rgba(255, 0, 0, 0.5)` | `rgba(255,0,0,0.5)` | n/a (new) |
| ` #FF0000 ` | `rgba(255,0,0,1)` | RESOLVED (JS trims for both) |
| `rebeccapurple` / `` / `FF0000` | `null` | no (dropped on both) |

`null` = the input is invalid/unknown and the color key is **dropped** (silent
fail) — identical on both platforms. See [§10](#10-known-divergences--gaps-today)
for the divergence list (items 1-6 now marked RESOLVED).

---

## 5. Yoga layout IR + enums + text measurement

The single primitive `computeLayout` calls is `__RNW_YOGA_LAYOUT(input): Frame[]`
(see §9.5). The IR types are in `src/layout/types.ts`; the mapper in
`src/layout/style.ts`; the enums in `src/layout/yogaEnums.ts`. The Node test mirror
is `test/yogaExecutorNode.mjs` (the native Hermes/JSI executors in
`HermesWidgetHost.cpp` / `RNWidgetHermesHost.mm` are asserted to mirror it — see
§10).

### 5.1 IR types — `src/layout/types.ts`

```ts
type Length = number | string;                         // points | "<n>%" | "auto"   (:9)
interface Edges {                                       // (:14-24)
  left?; top?; right?; bottom?; start?; end?; horizontal?; vertical?; all?: Length;
}
interface YogaStyleIR {                                 // (:29-57) all fields optional
  flexDirection?; justifyContent?; alignItems?; alignSelf?; alignContent?;
  flexWrap?; positionType?; display?: number;           // ENUMS ARE PLAIN NUMBERS
  flexGrow?; flexShrink?: number; flexBasis?; width?; height?;
  minWidth?; minHeight?; maxWidth?; maxHeight?: Length; aspectRatio?: number;
  margin?; padding?; position?: Edges; gap?: { all?; row?; column?: number };
}
interface YogaNodeIR { style: YogaStyleIR; children: number[]; }  // children = indices into nodes[] (:59-63)
interface YogaLayoutInput { root: number; width: Length; height: Length; nodes: YogaNodeIR[]; } // (:65-73)
interface Frame { left; top; width; height: number; }  // (:78-83)
```

`frames[i]` aligns by index to `input.nodes[i]`.

### 5.2 Style → IR mapping (the ONLY keys JS interprets) — `src/layout/style.ts:18-163`

Layout keys consumed: `flexDirection`, `justifyContent`,
`alignItems`/`alignSelf`/`alignContent`, `flexWrap`, `position`, `display` (only
`'none'` handled), `flex`/`flexGrow`/`flexShrink`, `flexBasis`/`width`/`height`/
`min*`/`max*`, `aspectRatio`, the `margin`/`padding` families
(`<base>`, `<base>Horizontal`/`Vertical`, `<base>Left`/`Top`/`Right`/`Bottom`,
`<base>Start`/`End`), position insets (`left`/`top`/`right`/`bottom`/`start`/`end`),
and `gap`/`rowGap`/`columnGap`.

- `len()` accepts a finite number (dp), a string ending in `'%'`, or `'auto'` —
  anything else is dropped. `num()` accepts only finite numbers. `enumOf()`
  requires exact string membership; unknown enum strings are dropped silently.
- **flex shorthand**: `flex > 0` → `{flexGrow:flex, flexShrink:1, flexBasis:0}`;
  explicit longhands then **override** the shorthand.
- `display` only reacts to `'none'`. No color/visual keys reach the IR.

**Style → IR fixtures:**

| Fixture | Demonstrates |
|---|---|
| [`fixtures/styles/row-justify-align.json`](./fixtures/styles/row-justify-align.json) | `'row'/'space-between'/'center'` → `{flexDirection:2, justifyContent:3, alignItems:2}` (numeric enums). |
| [`fixtures/styles/flex-shorthand.json`](./fixtures/styles/flex-shorthand.json) | `flex:1` → `{flexGrow:1, flexShrink:1, flexBasis:0}`. |
| [`fixtures/styles/flex-longhand-overrides.json`](./fixtures/styles/flex-longhand-overrides.json) | Longhands win: `{flex:1, flexGrow:3, flexShrink:0, flexBasis:12}` → `{flexGrow:3, flexShrink:0, flexBasis:12}`. |
| [`fixtures/styles/lengths-percent-auto.json`](./fixtures/styles/lengths-percent-auto.json) | `width:'50%'`, `height:30`, `maxWidth:'auto'`, `minHeight:10` passthrough. |
| [`fixtures/styles/padding-shorthand-family.json`](./fixtures/styles/padding-shorthand-family.json) | `padding`+`paddingHorizontal`+`paddingTop` → `{all,horizontal,top}` Edges. |
| [`fixtures/styles/position-absolute-insets.json`](./fixtures/styles/position-absolute-insets.json) | `position:'absolute'` → `positionType:2` + `position:{left,top,right}`. |
| [`fixtures/styles/gap-family.json`](./fixtures/styles/gap-family.json) | `gap`+`rowGap`+`columnGap` → `gap:{all,row,column}`. |
| [`fixtures/styles/visual-keys-dropped.json`](./fixtures/styles/visual-keys-dropped.json) | color/visual/unknown keys → `{}` (color-blind JS). |

### 5.3 Enums (PLAIN NUMBERS) — `src/layout/yogaEnums.ts`

Mirror Yoga's `YGEnums.h`.

| Enum | Values | Source |
|---|---|---|
| `FlexDirection` | `Column:0, ColumnReverse:1, Row:2, RowReverse:3` | `:8-13` |
| `Justify` | `FlexStart:0, Center:1, FlexEnd:2, SpaceBetween:3, SpaceAround:4, SpaceEvenly:5` | `:15-22` |
| `Align` (items/self/content) | `Auto:0, FlexStart:1, Center:2, FlexEnd:3, Stretch:4, Baseline:5, SpaceBetween:6, SpaceAround:7, SpaceEvenly:8` | `:24-34` |
| `Wrap` | `NoWrap:0, Wrap:1, WrapReverse:2` | `:36-40` |
| `Edge` | `Left:0, Top:1, Right:2, Bottom:3, Start:4, End:5, Horizontal:6, Vertical:7, All:8` | `:43-53` |
| `PositionType` | `Static:0, Relative:1, Absolute:2` | `:55-59` |
| `Gutter` (gap axis) | `Column:0, Row:1, All:2` | `:62-66` |
| `Display` | `Flex:0, None:1` | `:68-71` |

> **Enum index asymmetry to port carefully:** `Edge` has `Horizontal:6, Vertical:7,
> All:8`; `Gutter` has `Column:0, Row:1, All:2`. Margin/padding/position use Edge
> indices; `gap` uses Gutter indices. `PositionType.Static(0)` and `Display.Flex(0)`
> are never emitted by the mapper (only `Absolute`/`Relative` and `None`).

### 5.4 Synthetic root + child wiring — `src/layout/index.ts:65-113`

`ROOT=0` is a synthetic `FlexDirection.Column` node sized to the cell
(`{flexDirection:0, width:cellWidth, height:cellHeight}`); the real top-level nodes
become its flex children (so child frames are relative to the cell origin). `visit()`
DFS-pushes nodes and records a parallel `refs[]` aligned by index. For a **text
leaf** (`kind==='text'` OR element `type==='Text'`): `style = styleToYoga(...)`; if
`style.width===undefined` set it to `measureText` width; same for height (explicit
`Text` style width/height win). The leaf's text children do **not** become Yoga
nodes.

An **image leaf** (`isImageLeaf`, element `type==='Image'`) is wired the same way
but its basis comes from the `source` **display size** instead of `measureText`: if
`style.width===undefined` and the source has a finite intrinsic `width`, set it to
`width/scale` (same for height); an explicit `<Image style>` size wins, and a
bare-string source (no intrinsic dims) leaves the basis undefined so the style or
`0` decides. See the [`Image` node](#image-node-static-image-leaf--packagesauthoringcomponentsimagetsx).

### 5.5 Text measurement — `src/layout/measureText.ts:13-39`

```ts
measureText(text: string, fontSize = 14): { width: number; height: number }
// DEFAULT_FONT_SIZE=14, GLYPH_ASPECT=0.55, LINE_HEIGHT=1.3
// width  = ceil(longestLineChars * fontSize * 0.55)
// height = ceil(lines.length      * fontSize * 1.3)
// splits on '\n' only (no wrapping); empty string -> width 0, height ceil(fontSize*1.3)
```

Deliberately approximate (no real font metrics). The estimate is the **layout
contract**, not the rendered pixel width — the native adapter leaves the real
TextView at `wrap_content` so drawn text is never clipped (`measureText.ts` header).

Captured in [`fixtures/text-measure.json`](./fixtures/text-measure.json): e.g.
`'Hello'@14 → {39,19}`, `'Weather Today'@20 → {143,26}`, `'72°'@28 → {47,37}`,
`'Line1\nLine2'@16 → {44,42}`, `''@14 → {0,19}`.

### 5.6 Yoga executor fixtures (VERIFIED against `yoga-layout` npm)

| Fixture | Verifies |
|---|---|
| [`fixtures/yoga/row-two-children.json`](./fixtures/yoga/row-two-children.json) | Row 200×100, fixed 50×40 + flex:1 → frames `{0,0,50,40}` and `{50,0,150,100}`. |
| [`fixtures/yoga/column-basic.json`](./fixtures/yoga/column-basic.json) | Column stacking two flex:1 → `{0,0,200,50}`, `{0,50,200,50}`. |
| [`fixtures/yoga/column-padding.json`](./fixtures/yoga/column-padding.json) | `padding:{all:10}` bakes into child origin → `{10,10,180,80}`. |
| [`fixtures/yoga/nested-row-in-column.json`](./fixtures/yoga/nested-row-in-column.json) | Nesting + `justifyContent:1`/`alignItems:2` → centered 40×40 children. |
| [`fixtures/yoga/percent-and-margin.json`](./fixtures/yoga/percent-and-margin.json) | `width:'50%'` + `margin:{all:8}` → `{8,8,100,30}`. |
| [`fixtures/yoga/text-leaf-estimate.json`](./fixtures/yoga/text-leaf-estimate.json) | `measureText('Hello',14)={39,19}` becomes the leaf basis → frame `{0,0,39,19}`. |

---

## 6. Envelopes: Invoke / Load / Fetch

`__RNW_WIDGET_RENDER` returns a **bare array**; the other outbound entries and the
fetch primitive use `{ok,...}` **envelopes**. This asymmetry is intentional
(`src/headless.ts:83` — render's bare-array return is kept unchanged).

### 6.1 `InvokeResult` (action invoke) — `src/actions.ts:49-54`, produced `:91-102`

```ts
interface InvokeResult { ok: boolean; result?: unknown; error?: string; state?: Record<string,unknown>; }
```

Returned by `invokeAction(name, paramsJson?, storageJson?)` as a **JSON string**.

- **Success**: `{ ok:true, result }` where `result` is the handler's return, or
  `null` when it returns `undefined` (`:94` coerces `undefined → null`; never
  omitted on success). `state` is **added only if** the handler wrote storage
  (`dumpStorageIfDirty() !== null`, `:93-95`) and is the **full mutated blob** to
  persist.
- **Failure** (unknown action / handler throw): `{ ok:false, error }` with **no
  `result`, no `state`** (`:77, :101`).
- Bad params JSON does **not** fail — it is logged and `params` falls back to `{}`
  (`:81-89`). **Never throws.**

| Fixture | Case |
|---|---|
| [`fixtures/envelopes/invoke-increment.json`](./fixtures/envelopes/invoke-increment.json) | `increment` over `{count:9}` with `{amount:5}` → `{ok:true, result:{count:14}, state:{count:14}}`. |
| [`fixtures/abi/invoke-with-state.json`](./fixtures/abi/invoke-with-state.json) | Via `__RNW_ACTIONS.invoke('increment','{"amount":7}','{"count":0}')` → `{ok:true, result:{count:7}, state:{count:7}}`. |
| [`fixtures/envelopes/invoke-no-write.json`](./fixtures/envelopes/invoke-no-write.json) | `readonly` returns a value but doesn't write storage → `{ok:true, result}` with **`state` omitted**. |
| [`fixtures/envelopes/invoke-unknown.json`](./fixtures/envelopes/invoke-unknown.json) | Unknown action → `{ok:false, error:'no action "does-not-exist"'}`. |

### 6.2 `LoadResult` (data-load) — `src/loader.ts:67-71`, produced `:96-139`; `src/headless.ts:72-79`

```ts
interface LoadResult { ok: boolean; data?: unknown; error?: string; }
```

Returned by `runLoader(name, ctxJson?)` as a `Promise<string>`. Exposed via
`__RNW_LOAD(widgetName, ctxJson?)`. **Three shapes today:**

1. **Success**: `{ ok:true, data }`, `data` = loader result or `null` when it
   returns `undefined` (`:133`).
2. **Failure**: `{ ok:false, error }` when the loader rejects (`fail('rejected')`)
   or synchronously throws (`fail('threw')`), **or** when `runLoader` is called
   with an **unregistered loader name** (`:94-98`, `no loader "x". Registered: …`).
3. **No-loader no-op**: `{ ok:true, data:null }` — produced in `__RNW_LOAD`
   (`src/headless.ts:74-77`) when `getWidgetLoaderName(widgetName) == null` (widget
   declared no loader, **or** the widget name is unknown so it has no loader
   binding). `__RNW_LOAD` **never rejects**.

`LoaderContext` (`src/loader.ts:21-28`, built `:110-120`):
`{ props, storage, width?, height?, widget, config? }`. Defaults when fields
absent/wrong-typed: `props→{}`, `storage→{}`, `width`/`height`→`undefined` (kept
only if `typeof === 'number'`), `widget→''` (kept only if string),
`config→undefined` (kept only if object). Before invoking the loader, `runLoader`
calls `loadStorageSnapshot(JSON.stringify(ctx.storage))` so the loader can read
`getWidgetStorage(...)` (`:108`).

| Fixture | Case |
|---|---|
| [`fixtures/envelopes/load-weather.json`](./fixtures/envelopes/load-weather.json) | Reads `city:'Paris'` from storage, awaits mocked fetch (canned wttr.in j1) → `{ok:true, data:{city:'Paris',tempF:68,summary:'Sunny'}}`. Records URL `https://wttr.in/Paris?format=j1` + `optsJson` sent to `__RNW_FETCH`. |
| [`fixtures/abi/load-weather.json`](./fixtures/abi/load-weather.json) | Same via `__RNW_LOAD('weather', …)` with the native-style ctx (no `props`). |
| [`fixtures/envelopes/load-no-loader.json`](./fixtures/envelopes/load-no-loader.json) | `__RNW_LOAD('default','{}')` → `{ok:true, data:null}` (default declares no loader). |
| [`fixtures/envelopes/load-unknown-widget.json`](./fixtures/envelopes/load-unknown-widget.json) | `__RNW_LOAD('nope-not-a-widget','{}')` → `{ok:true, data:null}` (no binding → no-op, **not** a hard error). |
| [`fixtures/envelopes/load-unknown-loader.json`](./fixtures/envelopes/load-unknown-loader.json) | **Direct** `runLoader('ghost')` → `{ok:false, error:'no loader "ghost". Registered: weather.'}` — **unreachable via `__RNW_LOAD`** (see §10). |

### 6.3 `FetchEnvelope` (what `__RNW_FETCH` resolves to) — `src/runtime/fetch.ts:15-22`, consumed `:44-94`

```ts
interface FetchEnvelope { ok?; status?; statusText?; headers?; body?; error?: ... } // EVERY field optional
```

`__RNW_FETCH(url, optsJson)` returns a **JSON string** (the real host: `Promise<string>`;
a sync mock returning a plain string is normalized by `Promise.resolve`). Consumption:

- **Thrown** (rejected fetch) when `env.ok === false` **OR** `typeof env.error ===
  'string'`; message = `env.error ?? 'fetch failed (HTTP ${env.status ?? "?"})'`.
- Otherwise `makeResponse` derives: `status` = number or `0`; `ok = env.ok ??
  (status>=200 && status<300)`; `statusText` = string or `''`; `headers =
  env.headers ?? {}`; body text = string or `''`. `res.text()` resolves the body;
  `res.json()` defers `JSON.parse(body)` into a microtask.
- A non-JSON envelope string → `Error('__RNW_FETCH returned non-JSON: …')`.

**The `optsJson` the polyfill SENDS** to `__RNW_FETCH`:
`JSON.stringify({ method: init?.method ?? 'GET', headers: init?.headers ?? {}, body: init?.body })`.

`RNWResponse` (`src/runtime/fetch.ts:35-58`) is a plain object (not a class —
vendored Hermes rejects class expressions): `{ ok, status, statusText, headers,
text(), json() }`. Installed as `globalThis.fetch` **only** when `__RNW_FETCH`
exists and `fetch` isn't already defined (`src/runtime/polyfills.ts:146`).

| Fixture | Case |
|---|---|
| [`fixtures/envelopes/fetch-success.json`](./fixtures/envelopes/fetch-success.json) | `fetch('…',{method:'POST',headers:{a:'b'},body:'p'})` → sends `optsJson` `{"method":"POST","headers":{"a":"b"},"body":"p"}`; derived `Response {ok:true,status:200,statusText:'',headers:{}}`; `res.json()` parses the canned body. |
| [`fixtures/envelopes/fetch-error.json`](./fixtures/envelopes/fetch-error.json) | Envelope `{ok:false, error:'boom'}` → fetch **rejects** with `Error: boom`. |

---

## 7. WidgetStorage snapshot protocol — `src/storage.ts:13-56`

"Snapshot in, data out." Persisted storage is a **single JSON object blob** (e.g.
`{count:9}`, `{city:'Paris'}`) — **not** per-key entries. Module-level singleton:

```ts
let state: Record<string, unknown> = {};
let dirty = false;
loadStorageSnapshot(json?): void          // RESETS state={} & dirty=false, then parses json if non-empty
dumpStorageIfDirty(): Record|null         // whole blob if dirty, else null
getWidgetStorage<T>(key, fallback?): T     // hasOwnProperty check (a stored undefined/falsy is returned, not the fallback)
setWidgetStorage(key, value): void         // mutates state[key], sets dirty=true
```

- `loadStorageSnapshot` on a non-object / bad JSON leaves `state={}` (bad JSON is
  **logged, not thrown**, `:27-30`).
- **Lifecycle**: every entry point (`renderRegisteredWidget`, `invokeAction`,
  `runLoader`) calls `loadStorageSnapshot` **first**. Only the **action path**
  returns the dumped blob (in `InvokeResult.state`) for the host to persist;
  render/load snapshots are read-only and discarded. (Storage round-trip is visible
  end-to-end in `fixtures/abi/render-default-basic.json`, where `storageJson
  {"count":9}` renders the count text `9`.)

---

## 8. RefreshPolicy — `src/registerWidget.ts:29-33`, `getWidgetPolicy` `:70-72`

```ts
type RefreshPolicy =
  | { kind: 'never' }
  | { kind: 'after';    inMs: number }
  | { kind: 'periodic'; everyMs: number }
  | { kind: 'atDates';  dates: number[] };   // dates = epoch-ms timestamps
```

4-variant discriminated union. `getWidgetPolicy(name)` returns the registered
policy or defaults to `{ kind:'never' }`. Set per-widget via
`registerWidget(component, name, { refresh })` (`RegisterWidgetOptions`,
`:36-43`). Exposed as a JSON string via `__RNW_WIDGET_POLICY(widgetName)`
(`src/headless.ts:84-85`).

**The native scheduler that would consume this is NOT built** — see §10 / §9.4.

Captured in [`fixtures/abi/policy.json`](./fixtures/abi/policy.json):
`'weather' → {kind:'periodic', everyMs:1800000}` (30 min); `'default' →
{kind:'never'}`.

### 8.1 The Timer node is a SEPARATE axis — self-ticking, NOT a reload

`RefreshPolicy` is the **reload** axis: it tells the (unbuilt) native scheduler when
to re-boot Hermes and produce a NEW tree/timeline entry — at best a per-minute
cadence, always against a budget. **Sub-minute motion (clocks, countdowns) does NOT
use this axis at all.** It is expressed declaratively with a [`Timer` node](#timer-node-self-ticking-clock-leaf--packagesauthoringcomponentstimertsx)
(§2) that maps to a native **self-updating** view — iOS `Text(timerInterval:)` /
`Text(_, style:.timer)`, Android `Chronometer`. Those views animate their own digits
every second with **NO Hermes reload, NO new timeline entry, and NO refresh budget**.
So a widget that shows a live countdown sets `refresh: {kind:'never'}` (or whatever
its DATA cadence is) and places a `<Timer to={…}/>`; the two axes are orthogonal.

---

## 9. The `__RNW_*` ABI (both directions)

### Outbound — native host **calls** JS (4 entries)

#### 9.1 `__RNW_WIDGET_RENDER` (sync, pure)
- **Defn**: `src/headless.ts:52-57` → `renderRegisteredWidget`
  (`src/registerWidget.ts:142-180`).
- **Signature**: `(propsJson, optsJson?, storageJson?, dataJson?): string`. **Arg
  order verified at both native call sites.**
- **`optsJson`** envelope = `{"width":<int dp>,"height":<int dp>,"widget"?:"<name>"}`
  — native builds it itself from `width`/`height`/`widgetName` (cpp:776-781,
  mm:726-731); JS never sees raw ints. `width`/`height` always present from native;
  `widget` omitted when null/empty.
- **`storageJson`** = persisted `WidgetStorage` blob JSON (native passes `"{}"` when
  empty). **`dataJson`** = loader result JSON, **only** supplied by the load+render
  path; the plain render path passes **3 args** (so `dataJson` is `undefined` in JS).
  On the 4-arg load path an empty `""` `dataJson` is likewise treated as no data —
  `parseJsonValue(undefined)` and `parseJsonValue("")` both return `undefined`
  (`src/registerWidget.ts:125-126`), so the `data` prop is omitted either way.
- **Returns**: a **bare** `SerializedNode[]` JSON array; error → error-card array;
  **never throws**.
- **Native callers**: Android `HermesWidgetHost.cpp:788-818` (3-arg
  `nativeRender`), `:733-751` (4-arg `loadAndRenderCore`); iOS
  `RNWidgetHermesHost.mm:738-761` (3-arg `renderCore`), `:1014-1032` (4-arg
  `loadAndRenderCore`).
- **Fixtures**: `fixtures/abi/render-default-basic.json` (3-arg),
  `render-with-data-4arg.json` (4-arg); shape fixtures in `fixtures/nodes/*`.

#### 9.2 `__RNW_ACTIONS.invoke` (sync)
- **Defn**: `src/headless.ts:61-64` → `invokeAction` (`src/actions.ts:63-103`).
- `__RNW_ACTIONS` is an **OBJECT** with an `.invoke` method (not a bare function);
  native reads global `__RNW_ACTIONS` then its `invoke` property.
- **Signature**: `invoke(name, paramsJson?, storageJson?): string`. **Arg order
  verified.** Native defaults `paramsJson`/`storageJson` to `"{}"`.
- **Returns**: the `InvokeResult` envelope (§6.1); `state` present only on a write;
  `result===undefined → null`. Never rejects/throws across the boundary.
- **Native callers**: Android `HermesWidgetHost.cpp:849-869`; iOS
  `RNWidgetHermesHost.mm:781-797`.
- **Fixtures**: `fixtures/abi/invoke-with-state.json`, `fixtures/envelopes/invoke-*`.

#### 9.3 `__RNW_LOAD` (async)
- **Defn**: `src/headless.ts:72-79` → `runLoader` (`src/loader.ts:92-140`).
- **Signature**: `(widgetName, ctxJson?): Promise<string>`. **Arg order verified.**
- **`ctxJson`** as native builds it = `{"storage":<obj>,"width":<int>,"height":<int>,
  "widget"?:"<name>"}` (Android `MainActivity.kt:40`, iOS `RNWidgetRuntime.swift:84-86`).
  Native passes `widgetName` defaulting to `"default"` when empty (cpp:690, mm:971)
  and `ctxJson` `"{}"` when empty.
- **Returns**: `LoadResult` envelope (§6.2); **never rejects**. Native then
  `JSON.parse`s it, re-stringifies `env.data`, and feeds it as
  `__RNW_WIDGET_RENDER`'s 4th arg (cpp `extractLoadData:598-616`, mm:879-897).
- **Promise pump**: driven natively with a deadline; on timeout pending fetches
  resolve to `{ok:false,error:'timeout'}` (iOS `pumpLoad`,
  `RNWidgetHermesHost.mm:843-869, 946`). **The deadline default DIVERGES by
  platform**: iOS `deadlineMs:8000` (`RNWidgetRuntime.swift:73`) vs Android
  `DEFAULT_DEADLINE_MS = 20_000` (`HermesWidgetHost.kt:122`) — see §10.31.
- **Native callers**: Android `HermesWidgetHost.cpp:686-728`; iOS
  `RNWidgetHermesHost.mm:967-1009`.
- **Fixtures**: `fixtures/abi/load-weather.json`, `fixtures/envelopes/load-*`.

#### 9.4 `__RNW_WIDGET_POLICY` (sync) — **defined in JS, NO native caller**
- **Defn**: `src/headless.ts:84-85` → `getWidgetPolicy`
  (`src/registerWidget.ts:70-72`).
- **Signature**: `(widgetName): string`; returns a `RefreshPolicy` JSON; defaults
  `{kind:'never'}`.
- **No native host calls it** — grep for `__RNW_WIDGET_POLICY` across `android/` and
  `ios/` returns **zero** `.cpp/.mm/.h/.kt/.swift` matches (re-verified). Exercised
  only by `test/loader.test.mjs` + `fixtures/abi/policy.json`. The scheduler that
  would consume it (iOS `TimelineReloadPolicy` / Android `WorkManager`) is unbuilt.

### Inbound — host **provides**, JS **consumes**

#### 9.5 `__RNW_YOGA_LAYOUT` (sync JSI host fn, arity 1)
- **Provider**: Android `HermesWidgetHost.cpp:300-352` (`installYogaLayout`); iOS
  `RNWidgetHermesHost.mm:336-403`. Installed **before** bundle eval (in
  `bootRuntime`). Node-test mirror: `test/yogaExecutorNode.mjs`.
- **Consumer**: `src/layout/*` (`computeLayout`, called from
  `src/registerWidget.ts:171`).
- **Signature**: the JS IR type `YogaLayoutInput` (`src/layout/types.ts:65-73`)
  declares `{ root: number; width: Length; height: Length; nodes: YogaNodeIR[] }` —
  `width`/`height` are **required `Length`** (`number|string`) and `computeLayout`
  always supplies them as numbers (`src/layout/index.ts:100-105`). The native
  executor coerces any non-number (or absent) value to `YGUndefined`, so
  optional-number is the *effective* host contract even though the JS-declared shape
  is required. Returns `Frame[]` parallel to `input.nodes`. Style values are
  **numeric enums** + `Length`; Edge props are objects keyed
  `left/top/right/bottom/start/end/horizontal/vertical/all`; `gap` is
  `{all?,row?,column?}`. Empty
  `nodes` or bad `root` ⇒ `[]`. iOS validates root bounds; both free Yoga nodes on
  every exit. **JS-vs-native contract matches** (no mismatch observed; native C++
  not diffed line-by-line — see §10).

#### 9.6 `__RNW_FETCH` (JSI host fn, arity 2) — **conditionally installed**
- **Provider**: Android `HermesWidgetHost.cpp:445-497` (`installFetch`, OkHttp via
  `RnwFetcher.kt`); iOS `RNWidgetHermesHost.mm:616-668` (NSURLSession).
- **Consumer**: `src/runtime/fetch.ts:71-96` (builds `globalThis.fetch`), gated in
  `src/runtime/polyfills.ts:146`.
- **Signature**: `(url: string, optsJson: string): Promise<string>`. `optsJson` in =
  `{"method","headers","body"?}` (built by the polyfill). Resolves a
  `FetchEnvelope` JSON (§6.3).
- **Installed ONLY on the load+render path** (`installFetchFn=true` in
  `bootRuntime`). The plain render/action boots do **not** install it, so
  `globalThis.fetch` is absent there (`fetch.ts:72` bails if `__RNW_FETCH` absent).
- Native success envelope: iOS `{ok:true,status,headers,body}`
  (`buildFetchEnvelope`, `RNWidgetHermesHost.mm:547-550`, header keys lowercased
  `:543`), **no `statusText`**; iOS caps body at 256 KB and rejects
  non-text/json content-type as `{ok:false}`. Android (`RnwFetcher.kt:122-126`)
  **does** emit `statusText` (`r.message`) + lowercased headers, also a 256 KB cap.

#### 9.7 `console` / `__RNW_log` (host provides `__RNW_log`; JS installs `console`)
- **`__RNW_log` is HOST-PROVIDED, not JS-defined.** Signature: `(level:
  'log'|'warn'|'error'|'info', message: string): void` (JSI host fn). There is **no
  `__RNW_log` defined anywhere in `src/`** — JS only **consumes** it (confirmed by
  grep: `src/runtime/setupConsole.ts:25-26` reads `globalThis.__RNW_log`; no JS
  assignment to it).
- **Provider**: Android `HermesWidgetHost.cpp:122-153` (`__RNW_log` →
  `__android_log_print`, plus a 1-arg `console` bootstrap via `evaluateJavaScript`);
  iOS `RNWidgetHermesHost.mm:107-160` (`__RNW_log` → `os_log` + `NSLog`, plus a
  1-arg `console` built via JSI host fns — the lean VM can't compile source).
- **Consumer**: `src/runtime/setupConsole.ts:18-81` (gated on `typeof __RNW_log ===
  'function'`). It **overwrites** `globalThis.console` with a rich multi-arg shim
  (JSON.stringify objects, `Error.stack`, `[Circular]`) that formats into one string
  per `(level, message)` and calls `__RNW_log`. If `__RNW_log` is missing it bails
  gracefully, leaving the native bootstrap console in place.

#### 9.8 Scheduling globals (host provides; JS/React consume)
- `queueMicrotask(cb)`, `setTimeout(cb, ms?)→number`, `clearTimeout(id)`,
  `setInterval(...)` (**NO-OP**, returns `0` on **both** platforms), `clearInterval(id)`
  — all HOST-PROVIDED **before eval**. `queueMicrotask`/`setTimeout` enqueue onto
  Hermes' own microtask queue (`Promise.resolve().then(cb)`); **`setTimeout` ignores
  its delay**; `setInterval` is a no-op (no live loop). `setTimeout`'s returned id
  **DIVERGES**: Android an incrementing counter (`nextId++` from 1,
  `HermesWidgetHost.cpp:170-176`) vs iOS a constant `1` (`RNWidgetHermesHost.mm:203`)
  — behaviorally minor since `clearTimeout` is effectively a no-op for these
  deferred-microtask timers. See §10.32.
- **Provider**: Android `HermesWidgetHost.cpp:162-185` (`installScheduling`, via JS
  source eval); iOS `RNWidgetHermesHost.mm:167-223` (via JSI host fns — same
  contract, different mechanism).
- **Consumer**: `src/runtime/polyfills.ts:33-82` (`scheduleSoon` prefers
  `queueMicrotask`, falls back to `setTimeout`; also polyfills
  `setImmediate`/`clearImmediate`). `polyfills.ts` **throws loudly** if neither
  `queueMicrotask` nor `setTimeout` exists.

#### 9.9 `console`-bridge fixture
[`fixtures` note] The console bridge is described above; no dedicated `.json`
fixture is committed for it (the existing tests assert console behavior inline).

---

## 10. Known divergences & gaps (today)

Recorded as **reality**, not fixed. Each is cited.

### Color / style

> **Items 1-6 RESOLVED in Phase 2c — color is now resolved IN JS.**
> `packages/reconciler/resolveStyle.ts` resolves EVERY color input to the single
> canonical `rgba(r,g,b,a)` form (see §4.0) before serialization; `Style.kt` and
> `Style.swift` now read ONLY that form via `parseRgba` and have **no** hex /
> named / alpha-order / whitespace logic of their own. There is exactly one
> resolver, so these six divergences are structurally impossible — not merely
> fixture-tested. The per-platform `ios`/`android` columns are gone from
> `fixtures/colors.json`, which is now `_runtimeGenerated:true` (the
> `resolveColor` input→output truth table). The original divergences, for the
> record:

1. ~~**CRITICAL — 8-digit hex alpha ORDER differs.**~~ **RESOLVED.** Was: iOS read
   `#RRGGBBAA` (alpha last), Android read 8-digit as `#AARRGGBB` (alpha first).
   Now JS resolves `#RRGGBBAA` (alpha LAST, RN convention) uniformly: `#FF000080`
   → `rgba(255,0,0,0.502)` for both (`fixtures/colors.json#hex8_alpha`).
2. ~~**`#RGB` 3-digit short hex**~~ **RESOLVED.** Was: iOS expanded, Android threw →
   `null`. Now JS expands `#RGB`/`#RGBA` for both (`#hex3_short`).
3. ~~**Named-color table mismatch.**~~ **RESOLVED.** Was: iOS table ≠ Android table.
   Now JS ships ONE sRGB union table (iOS set + Android extras
   `yellow/cyan/magenta/aqua/fuchsia/lime/maroon/navy/olive/purple/silver/teal/…`),
   resolved identically for both (`#named_yellow`, `#named_cyan`, `#named_magenta`).
4. ~~**`transparent`/`clear`**~~ **RESOLVED.** Was: iOS → `.clear`, Android → `null`.
   Now JS maps both → `rgba(0,0,0,0)` for both platforms (`#named_transparent`,
   `#named_clear`).
5. ~~**Shared names render different RGBA**~~ **RESOLVED.** Was: iOS SwiftUI
   adaptive system colors (`.red` ≈ 255,59,48) vs Android pure sRGB. Now JS
   resolves all named colors to pure sRGB → `red` = `rgba(255,0,0,1)` for both
   (`#named_red`, `#named_grey_spelling`).
6. ~~**Whitespace**~~ **RESOLVED.** Was: iOS trimmed, Android didn't → `null`. Now
   JS trims before resolving for both (`#whitespace_hex`).
7. ~~**`borderRadius` is iOS-only**~~ **RESOLVED (Phase 3a).** Was: iOS clipped to
   `RoundedRectangle(cornerRadius:)` (`WidgetTreeView.swift`) while Android
   `WidgetRenderer.kt` never read it (square corners). Now Android reads
   `borderRadius` (dp) via `Style.borderRadius()` and clips the box with
   `RemoteViews.setViewOutlinePreferredRadius(R.id.rnw_container, radius,
   COMPLEX_UNIT_DIP)` (API 31+, minSdk 31) on the same background-bearing box
   iOS rounds — both apply only for a positive radius. The serialized wire value
   (a non-color visual key carried verbatim by `resolveStyle`) is recorded in
   [`fixtures/styles/border-radius-passthrough.json`](./fixtures/styles/border-radius-passthrough.json).
8. **Text default-color/font-size fallbacks differ.** iOS: color `?? .primary`,
   fontSize `?? 14` (`WidgetTreeView.swift:147-148`). Android: applies **no**
   `setTextColor`/`setTextViewTextSize` when absent → platform TextView defaults
   (`WidgetRenderer.kt:71-81`).
9. **`backgroundColor` fallback**: iOS explicit `?? .clear`
   (`WidgetTreeView.swift:102`); Android calls `setBackgroundColor` only when a
   color parses (else RemoteViews default). Visually similar, value contract differs
   (`null` vs `.clear`).
10. **No validation / no warnings on any layer** for malformed style/color values
    — Android catches `IllegalArgumentException`→`null`, iOS returns `nil`,
    JS `enumOf/len/num` return `undefined`, all silently.
11. **`fontWeight` / `textAlign` / `numberOfLines` are NOT implemented** on any
    layer (`Text.tsx` mentions `numberOfLines` as "Reserved for Phase 1+"; no native
    reader). **Toggle** has no Toggle-specific styling yet (routed through the
    generic box path on both platforms).

### Wire format
12. **Text-leaf `layout`**: declared on `SerializedText` (`src/types.ts:72`) but a
    `<Text>`'s inner `kind:'text'` child typically gets **no** frame (folded into
    the parent Text leaf; `src/layout/index.ts:25-34`). Element `Text` nodes get
    frames; their inner text-child nodes do not.
13. **Error cards never get `layout`** (`errorTree` bypasses `computeLayout`,
    `src/registerWidget.ts:159-165`) even when a cell size is supplied —
    inconsistent with the happy path, by design.
14. **`layout` is ABSENT (not `null`)** when no cell size is passed or no Yoga
    engine is installed (`src/layout/index.ts:52-63`). "No engine" is a real,
    distinct, non-error runtime path; adapters must fall back to style sizing.
15. **Field emission order** is fixed (element `tag,kind,type,props,children`; text
    `tag,kind,text`) and `layout` is appended last — key-order-sensitive golden
    snapshots must account for this.

### Yoga IR
16. **`minWidth/minHeight/maxWidth/maxHeight` have no `auto` setter** in the
    executor — `'auto'` for those is silently dropped (unlike width/height/flexBasis/
    margin which support auto).
17. **Edge vs Gutter index asymmetry** (`Horizontal:6/Vertical:7/All:8` vs
    `Column:0/Row:1/All:2`, `src/layout/yogaEnums.ts`) — easy to conflate when
    porting.
18. **The native Hermes/JSI Yoga executor is asserted (by comment) to mirror
    `test/yogaExecutorNode.mjs` but was NOT diffed line-by-line here.** A divergence
    in C++/ObjC++ setter precedence / gutter indices / auto handling would not be
    visible from the JS/TS layer. The `yoga-layout`-generated fixtures are the
    cross-check; the native side is unverified in this pass.

### Envelopes / ABI
19. **`__RNW_LOAD` vs `runLoader` handle an unknown name DIFFERENTLY.** `__RNW_LOAD`
    keys off `getWidgetLoaderName(widgetName)` → unknown **widget** = `{ok:true,
    data:null}` no-op (`src/headless.ts:74-77`). Direct `runLoader` with an unknown
    **loader** name → `{ok:false, error:'no loader "x". …'}` (`src/loader.ts:94-98`).
    The hard-error branch is **unreachable via `__RNW_LOAD`** as wired today
    (`fixtures/envelopes/load-unknown-widget.json` vs `load-unknown-loader.json`).
20. **`data:null` is ambiguous**: both "loader ran and returned nothing"
    (`loader.ts:133`) and "no loader declared" (`headless.ts:76`) resolve to
    `{ok:true, data:null}`. Only the *absence of a loader binding* distinguishes
    them, not the envelope.
21. **`ctxJson` mismatch — `props`/`config` never set on-device.** JS `runLoader` /
    `LoaderContext` declare `props` and `config`, but neither native caller includes
    them: Android `MainActivity.kt:40` and iOS `RNWidgetRuntime.swift:84-86` build
    `{storage,width,height,widget}` only. So `ctx.props` is always `{}` and
    `ctx.config` always `undefined` on-device today. (`config` is plumbed in the JS
    type for future AppIntent-configurable iOS widgets; no native path sets it.)
22. **`FetchEnvelope.statusText` is platform-divergent.** Declared optional in JS
    (`src/runtime/fetch.ts:18`) and defaulted to `''` when absent. **Android emits
    it** (`r.message`, `RnwFetcher.kt:125`); **iOS does NOT** (`buildFetchEnvelope`
    emits `{ok,status,headers,body}` only, `RNWidgetHermesHost.mm:547-550`). So
    `res.statusText` is the HTTP reason phrase on Android but always `''` on iOS.
    `FetchEnvelope.headers` may also be omitted by error envelopes (defaults to `{}`).
23. **Render return is a BARE ARRAY; invoke/load/fetch are ENVELOPES.** Intentional
    asymmetry (`src/headless.ts:83`). Any `abi/*.json` schema must model render as an
    array and the others as objects.
24. **`__RNW_FETCH` is conditionally installed** (load+render boot only). Render and
    action boots have **no `globalThis.fetch`** — fixtures for those paths must not
    assume it exists.

### Named-in-plan but ABSENT today
25. **`__RNW_WIDGET_POLICY` has ZERO native callers** (grep across `android/`,
    `ios/`). It exists in JS (`src/headless.ts:84`) and is tested, but the
    iOS `TimelineReloadPolicy` / Android `WorkManager` scheduler that would consume
    `RefreshPolicy` is **unbuilt** (matches MEMORY: "Widget refresh plan: decided,
    not yet built"). Record-as-reality; do not wire.
26. **`__RNW_log` is host→global only** — it is **not** defined in JS (confirmed:
    only consumed in `src/runtime/setupConsole.ts`). The rebuild plan / comments
    that read as if JS owns it are misleading; both native hosts install it
    (`HermesWidgetHost.cpp:122-153`, `RNWidgetHermesHost.mm:107-160`).

> **The `Timer` node (sub-minute axis) IS built (Phase 4c) — unlike the reload
> scheduler above (item 25).** The two are intentionally different mechanisms:
> the unbuilt scheduler is the **reload** axis (re-boot Hermes → new entry, with a
> budget); the `Timer` node is the **self-ticking** axis and needs **no** native
> scheduler, **no** `__RNW_*` ABI, and **no** reload at all — it serializes as a
> plain `type:'Timer'` node (§2) that both renderers map to a self-updating native
> view (iOS `Text(timerInterval:)`/`.timer`, Android `Chronometer`). It is a pure
> wire-format + renderer feature, fully implemented on both platforms and covered
> by [`fixtures/nodes/timer.json`](./fixtures/nodes/timer.json) (conformance). See
> §2 and §8.1.

### Latent constraints
27. **Console / scheduling install mechanism diverges by platform (same contract).**
    Android installs `console` + scheduling via `evaluateJavaScript` (source eval);
    iOS installs both via JSI host fns because the lean/bytecode-only VM can't
    compile source. Anything installed via source on Android **must** be JSI-installed
    on iOS.
28. **Hermes-interop build patch is load-bearing** for reproducing any bundle
    fixture: `scripts/build-widget-bundle.mjs` `patchHermesInterop()` rewrites
    esbuild's `__copyProps` loop to `.forEach` so React's named exports resolve under
    Hermes 0.14. An un-patched bundle renders wrong.
29. **WidgetStorage is a module-level singleton** (`state`/`dirty`,
    `src/storage.ts:13-14`). Concurrent invoke/load/render in the same Hermes
    instance would clobber it; the design assumes **one-shot boots per call**.
30. **`ActionHandler` is typed synchronous** (`src/actions.ts:25`) and
    `invokeAction` does not `await` — an async handler would put a `Promise` into
    `result` and `dumpStorageIfDirty` would capture `state` before async work
    completes (Phase-3 "persist results + reload loop" is noted as not yet built).

### Load deadline / timer ids (platform-divergent native defaults)
31. **Load-pump deadline default DIVERGES.** The network-wait budget for `__RNW_LOAD`
    is **8000ms on iOS** (`RNWidgetRuntime.swift:73`) vs **20000ms on Android**
    (`HermesWidgetHost.kt:122`, `DEFAULT_DEADLINE_MS = 20_000`). Same envelope/timeout
    behavior (§9.3), different budget — a loader that takes ~10s succeeds on Android
    but times out on iOS.
32. **`setTimeout` returned id DIVERGES.** Android returns an incrementing counter
    (`nextId++` from 1, `HermesWidgetHost.cpp:170-176`); iOS always returns the
    constant `1` (`RNWidgetHermesHost.mm:203`). `setInterval` returns `0` on both.
    Behaviorally minor (clearTimeout is a no-op for these deferred-microtask timers),
    but the id contract is not uniform.
