import { createWidgetComponent } from '../createWidgetComponent';
import type { CommonProps } from '../types';

/** Text leaf — the RN `Text`. String/number children become text nodes in the
 *  serialized tree (shouldSetTextContent is false, so they're real instances).
 *  Maps to a RemoteViews TextView on Android. */
export interface TextProps extends CommonProps {
  /** Reserved for Phase 1+: numberOfLines, etc. */
}

export const Text = createWidgetComponent<TextProps>('Text');
