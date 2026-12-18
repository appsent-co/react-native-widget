import { createWidgetComponent } from '../../reconciler/createWidgetComponent';
import type { CommonProps } from '../../reconciler/types';

/**
 * Static image leaf — the RN `Image`. It serializes to a pure data node
 * (`type:'Image'`) carrying only its `source`, an optional `resizeMode`, and an
 * optional style; the native side maps it to an image view that paints the
 * decoded bytes into the Yoga-computed frame:
 *
 *   - iOS:     a SwiftUI `Image` (decoded from the data-URI bytes), with the
 *              frame applied as an explicit width/height and `.aspectRatio` /
 *              `.scaledToFill` chosen from `resizeMode`.
 *   - Android: an `ImageView` inside the RemoteViews tree, the bitmap set from
 *              the data-URI bytes and `scaleType` chosen from `resizeMode`.
 *
 * `source` is the object the standard JS image import yields
 * (`import logo from './logo.png'` -> `{ uri, width, height, scale }`, produced
 * by the esbuild image-asset plugin in scripts/build-widget-bundle.mjs). A bare
 * string is also accepted and normalized to `{ uri }`; with no intrinsic dims
 * the layout pass falls back to the style width/height (or 0).
 *
 * Unlike `Text`, the native adapter applies the computed frame as the image
 * view's EXPLICIT size (it is a measured leaf sized to `width/scale` x
 * `height/scale` in dp unless `style.width`/`style.height` overrides), so the
 * image is never left wrap_content.
 *
 * It is a pure serializable node: no callbacks, no live runtime. `source` and
 * `resizeMode` are plain data, so the wire shape is
 * `{type:'Image', props:{source, resizeMode?, style?}}`.
 */
export interface ImageSource {
  /** Supported URIs:
   *  - `data:<mime>;base64,<payload>` (bundled assets via esbuild or inline data)
   *  - `widget-asset://<name>` (managed copies from saveWidgetAsset)
   *  - `file://<path>` (local files inside the app sandbox / iOS App Group container)
   *  - `content://<authority>/...` (Android ContentResolver URIs)
   *  Both platforms automatically downsample images to the Yoga-computed frame
   *  size (and enforce a Binder byte budget on Android) to prevent OOM /
   *  `TransactionTooLargeException`. */
  uri: string;
  /** Intrinsic pixel width of the image (before scale division). */
  width?: number;
  /** Intrinsic pixel height of the image (before scale division). */
  height?: number;
  /** Asset scale: 1 (default), 2 for `@2x`, 3 for `@3x`. Display dp = px/scale. */
  scale?: number;
}

export type WidgetAccentedRenderingMode =
  | 'accented'
  | 'desaturated'
  | 'accentedDesaturated'
  | 'fullColor';

export interface ImageProps extends CommonProps {
  /** The image to paint. The primary path is the object produced by the esbuild
   *  import; a bare string is normalized to `{ uri: string }`. */
  source: ImageSource | string;
  /** How the image fills its frame. RN default `cover`. */
  resizeMode?: 'cover' | 'contain' | 'stretch' | 'center';
  /** iOS 18+ accented rendering mode for Tinted Home Screen / StandBy widgets
   *  (`.widgetAccentedRenderingMode(...)`). Defaults to `'accentedDesaturated'`
   *  on iOS 18 when `widgetRenderingMode != .fullColor`. Ignored on Android. */
  widgetAccentedRenderingMode?: WidgetAccentedRenderingMode;
  /** An Image is a leaf; it never has children. */
  children?: never;
}

export const Image = createWidgetComponent<ImageProps>('Image');
