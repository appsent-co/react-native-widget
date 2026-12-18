import { createWidgetComponent } from '../../reconciler/createWidgetComponent';
import type { CommonProps } from '../../reconciler/types';

export interface LinkProps extends CommonProps {
  /** Deep link / URL opened on tap. Launches the app/URL directly without
   *  booting the JS runtime. */
  url: string;
}

/** Tappable container that opens [url] on tap. */
export const Link = createWidgetComponent<LinkProps>('Link');
