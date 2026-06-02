import { createWidgetComponent } from '../createWidgetComponent';
import type { CommonProps } from '../types';

/** Flexbox container — the RN `View`. Layout is resolved by Yoga (Phase 1) and
 *  the result is mapped to RemoteViews containers on Android. */
export type ViewProps = CommonProps;

export const View = createWidgetComponent<ViewProps>('View');
