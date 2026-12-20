# Widget rendering

A widget is a self-contained snapshot. React runs while the host builds the
snapshot. Later, SwiftUI and RemoteViews can display it without a live React
tree. The renderer has no native mounting queue or persistent view registry.

## Preparing a snapshot

1. The reconciler builds mutable host instances. `src/reconciler/serialize.ts`
   copies them into JSON-safe nodes, resolves styles and drops callbacks.
2. `src/shadow/descriptors.ts` selects the component descriptor. Its optional
   `prepare` step runs after the children are serialized. Text resolves
   inherited attributes into runs. Image normalizes string sources. Unknown
   types retain the container behavior.
3. `src/layout/index.ts` asks for a temporary shadow node per layout box.
   A descriptor with a measurement function owns its content. Its descendants
   remain in the snapshot but receive no separate Yoga frames. This is how
   several nested Text spans form a single paragraph. Timer reserves space
   for a clock and Image uses intrinsic dimensions unless explicitly sized.
4. Yoga returns frames by index. The layout pass attaches frames to the
   existing serialized nodes. The host then serializes the result to JSON.
   Shadow nodes, descriptors and measure functions never cross that boundary.

## Drawing

`WidgetTreeView.swift` captures the SwiftUI environment. `WidgetRenderer.kt`
starts a new render for each RemoteViews variant.

On iOS, `RenderNode` maps each wire node to a native case as it is visited.
`WidgetNodeView` switches over those cases. Containers recurse through
`ForEach` using the same concrete view type. Bare strings, text, timers and
images are leaves. Buttons, links and unknown elements use the box renderer.

The built-in WidgetKit paths keep concrete SwiftUI types. `AnyView` is confined
to the public `RNWInteraction` callback API for custom hosts. Replacing one
callback leaves the other built-in interaction unchanged.

On Android, `WidgetRenderContext` traverses the tree. Both platforms' contexts hold
only the state for one render. The Android bitmap budget is shared by all
siblings in that variant and discarded before the next render.

Component files own their native drawing details. Interaction handlers bind
serialized button actions and links to host behavior. Android measurement
and bitmap text use the same StaticLayout builder. On iOS, CoreText measures
and SwiftUI draws the same resolved text runs. Plain text and existing
snapshots without runs still work.

## Changing a component

Start with its descriptor when the change affects layout or the wire format.
Keep platform drawing details in the corresponding renderer. Exercise both
native measurement and the Node fallback. Run `pnpm test` and `pnpm typecheck`.
After adding Swift sources, run CocoaPods installation in the example iOS
project before building. Check the actual launchers for changes to clipping,
font metrics, actions or accessibility.

## iOS timer regression check

Render this as the widget root with the background, label and both clocks
visible on the home screen. Check again after ten seconds. The label must
stay in place and the clocks should move in opposite directions. Use the
launcher for this check because Yoga frames alone cannot detect SwiftUI
expanding the parent stack beyond the widget bounds.

```tsx
import { Text, Timer, View } from '@appsent-co/react-native-widget';

function TimerProbe() {
  const now = Date.now();
  return (
    <View style={{ flex: 1, padding: 8, gap: 8, backgroundColor: '#172537' }}>
      <Text style={{ color: '#ffffff' }}>Timer probe</Text>
      <Timer from={now - 90000} style={{ color: '#ffffff' }} />
      <Timer to={now + 300000} style={{ color: '#ffffff' }} />
    </View>
  );
}
```
