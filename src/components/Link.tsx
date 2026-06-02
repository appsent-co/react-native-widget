import { createWidgetComponent } from '../createWidgetComponent';
import type { CommonProps } from '../types';

export interface LinkProps extends CommonProps {
  /** Deep link / URL opened on tap via a `getActivity` PendingIntent
   *  (ACTION_VIEW). No Hermes boot — it launches the app/URL directly. */
  url: string;
}

/** Tappable container that opens [url] on tap. */
export const Link = createWidgetComponent<LinkProps>('Link');
