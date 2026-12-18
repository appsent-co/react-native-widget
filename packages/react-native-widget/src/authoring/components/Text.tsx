import { createWidgetComponent } from '../../reconciler/createWidgetComponent';
import type { CommonProps } from '../../reconciler/types';

/** Text leaf, equivalent to RN `Text`. String/number children become real text
 *  nodes in the serialized tree (shouldSetTextContent is false). Maps to a
 *  RemoteViews TextView on Android and SwiftUI Text on iOS. */
export interface TextProps extends CommonProps {
  /** Maximum number of lines to display before truncating (mirrors RN Text). */
  numberOfLines?: number;
  /** Where to place the ellipsis when truncated (default `'tail'`). */
  ellipsizeMode?: 'head' | 'middle' | 'tail' | 'clip';
}

export const Text = createWidgetComponent<TextProps>('Text');
