---
title: "Text and images"
description: "Measure text with the native platform and bundle local images with the widget."
---

## Text

Place strings and numbers inside `Text`. Nested text inherits `color`,
`fontFamily`, `fontSize`, `fontWeight` and `textDecorationLine`. Use
`'line-through'` for completed tasks, `'underline'` for an underline or
`'underline line-through'` for both. A nested span can use `'none'` to clear
an inherited decoration. Lines follow the text color without changing layout.

Set line limits, alignment and
line height on the outer element. CoreText and StaticLayout measure the same
runs that the widget displays.

Add `fonts: ["./assets/Nunito-Regular.ttf", "./assets/Nunito-Bold.ttf"]` to the
plugin options alongside `widgets` and run prebuild again. Use the PostScript
name for both the filename and `fontFamily`. Select each custom weight by its
face name. Missing faces fall back to system fonts. Android draws rich text
into the widget bitmap budget and supplies the original text to TalkBack.

```tsx
<View widgetURL="demo://schedule" accessibilityLabel="Schedule">
  <Text style={{ fontFamily: 'Nunito-Regular', fontSize: 16 }}>
    Next up <Text style={{ fontFamily: 'Nunito-Bold', color: '#0066EE' }}>Sink</Text>
  </Text>
</View>
```

Register the URL in your app. Set `widgetURL` on the root view for taps
outside child buttons and links. Use `accessibilityLabel` on views, images
and buttons to describe their content or action. Set `accessibilityHidden` on
a decorative leaf or subtree. A labelled iOS `View` becomes one focus stop,
so keep independently actionable buttons and links outside that group.

```tsx
<Text numberOfLines={2} ellipsizeMode="tail"
      style={{ fontSize: 17, fontWeight: 'bold', color: '#0F172A' }}>
  Next train to Central Station
</Text>
```

`numberOfLines` bounds the line count. `ellipsizeMode` accepts `head`,
`middle`, `tail` and `clip`. Check truncation on both platforms, particularly
for multiline labels. A long translated label or a larger system font can
change the height.

## Import an asset

Place the image next to your widget component. The widget bundler inlines
PNG, JPEG, WebP and GIF imports as data URIs with intrinsic dimensions.

```tsx
import { Image } from '@appsent-co/react-native-widget';
import logo from './logo.png';

export function Logo() {
  return <Image source={logo} resizeMode="contain" style={{ width: 48, height: 48 }} />;
}
```

For TypeScript, add the package's image declarations to your existing
`tsconfig.json`. Preserve other entries in `files`.

```json
{
  "files": ["./node_modules/@appsent-co/react-native-widget/images.d.ts"]
}
```

The image size defaults to its pixel dimensions divided by scale. Explicit
dimensions win. A plain URI has no intrinsic size, so give it a width and
height. Choose `cover` (default), `contain`, `stretch` or `center`.

## Show an image from the app

Download remote images in the app. After the download completes, call
`await saveWidgetAsset('avatar.jpg', localUri)` from `/app`. Pass the returned
`widget-asset://avatar.jpg` string to `Image`. The native renderer resolves
it at display time. Set explicit dimensions. See the
[complete example](../data/shared-storage.md#share-images-and-files) for
replacement, file limits and cleanup.

You can also provide a local URI directly.

- On iOS, files shared with the extension must be in the App Group container.
- Android also accepts readable `content://` URIs.
- For a `file://` source, make sure the file still exists when the system
  renders the next snapshot.

An HTTP URL alone will not download an image. Size assets for the largest
displayed frame to limit bundle size, extension memory and Android IPC traffic.
See the [image example](https://github.com/appsent-co/react-native-widget/blob/main/example/widget/LogoWidget.tsx).
