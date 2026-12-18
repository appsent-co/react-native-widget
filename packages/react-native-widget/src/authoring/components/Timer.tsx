import { createWidgetComponent } from '../../reconciler/createWidgetComponent';
import type { CommonProps } from '../../reconciler/types';

/**
 * Self-ticking clock leaf — the one node that updates on screen without a Hermes
 * reload, a new timeline entry, or any refresh budget. It serializes to a pure
 * data node (`type:'Timer'`) carrying only epoch-ms endpoints and an optional
 * style; the native side maps it to a view that animates itself every second:
 *
 *   - iOS:     SwiftUI `Text(timerInterval:countsDown:)` / `Text(_, style:.timer)`
 *              (WidgetKit re-renders the digits with no provider call).
 *   - Android: a `Chronometer` (`setChronometerCountDown` for `to`), which the
 *              launcher ticks on its own with no app involvement.
 *
 * Exactly one of `to` / `from` is meaningful:
 *   - `to`   — countdown target (epoch ms). Renders the time remaining until then.
 *   - `from` — count-up origin (epoch ms). Renders the elapsed time since then.
 *
 * It is a pure serializable node: no callbacks, no live runtime. Both endpoints
 * are plain numbers, so the wire shape is `{type:'Timer', props:{to?,from?,style?}}`.
 */
export interface TimerProps extends CommonProps {
  /** Countdown target as epoch milliseconds. The view shows time until `to`. */
  to?: number;
  /** Count-up origin as epoch milliseconds. The view shows time since `from`. */
  from?: number;
  /** A Timer is a leaf; it never has children. */
  children?: never;
}

export const Timer = createWidgetComponent<TimerProps>('Timer');
