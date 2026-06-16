import type { ActionDescriptor } from '../registry/actions';
import { createWidgetComponent } from '../../reconciler/createWidgetComponent';
import type { CommonProps } from '../../reconciler/types';

export interface ToggleProps extends CommonProps {
  /** Current on/off state (the widget is a pure function of its props/storage,
   *  so this comes from the data, not local component state). */
  value?: boolean;
  /** Action fired when the user flips the switch. The new checked state is
   *  merged into the action params as `value`. */
  action?: ActionDescriptor;
}

/** Native `Switch` (API 31+ `setOnCheckedChangeResponse`). */
export const Toggle = createWidgetComponent<ToggleProps>('Toggle');
