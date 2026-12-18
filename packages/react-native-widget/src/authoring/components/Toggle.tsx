import type { ActionDescriptor } from '../registry/actions';
import { createWidgetComponent } from '../../reconciler/createWidgetComponent';
import type { CommonProps } from '../../reconciler/types';

export interface ToggleProps extends CommonProps {
  /** Current on/off state (the widget is a pure function of its props/storage,
   *  so this comes from the data, not local component state). */
  value?: boolean;
  /** Serialized descriptor reserved for native switch support. */
  action?: ActionDescriptor;
}

/** The current native renderers treat this as a container. For an interactive
 *  switch, use a Button with a named action and a stored boolean. */
export const Toggle = createWidgetComponent<ToggleProps>('Toggle');
