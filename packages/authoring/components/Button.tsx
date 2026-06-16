import type { ActionDescriptor } from '../registry/actions';
import { createWidgetComponent } from '../../reconciler/createWidgetComponent';
import type { CommonProps } from '../../reconciler/types';

export interface ButtonProps extends CommonProps {
  /** Action fired on tap. A tap boots a one-shot Hermes that runs the handler;
   *  there is no live `onPress` callback. */
  action?: ActionDescriptor;
}

/** Tappable container. Renders its children inside a FrameLayout and wires the
 *  `action` to a broadcast PendingIntent on Android. */
export const Button = createWidgetComponent<ButtonProps>('Button');
