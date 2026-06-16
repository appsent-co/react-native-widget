import { createWidgetComponent } from '../../reconciler/createWidgetComponent';
import type { CommonProps } from '../../reconciler/types';

/** Text leaf, equivalent to RN `Text`. String/number children become real text
 *  nodes in the serialized tree (shouldSetTextContent is false). Maps to a
 *  RemoteViews TextView on Android. */
export interface TextProps extends CommonProps {}

export const Text = createWidgetComponent<TextProps>('Text');
