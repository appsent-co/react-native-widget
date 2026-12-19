import { createWidgetComponent } from '../../reconciler/createWidgetComponent';
import type { CommonProps } from '../../reconciler/types';

/** Flexbox container — the RN `View`. Layout is resolved by Yoga and the result
 *  is mapped to RemoteViews containers on Android. */
export interface ViewProps extends CommonProps {
  /** Default destination for taps outside child actions. Set on the root View. */
  widgetURL?: string;
}

export const View = createWidgetComponent<ViewProps>('View');
