package com.appsent.widget

import android.content.ComponentName

/**
 * Broadcast contract for widget action taps. The adapter ([WidgetRenderer])
 * builds a `getBroadcast` PendingIntent with [ACTION] + these extras targeting
 * the widget's provider; [BaseWidgetProvider.onReceive] routes it to a one-shot
 * Hermes that runs the handler.
 *
 * `am broadcast -a com.appsent.widget.ACTION -n <pkg>/<provider> \
 *    --es rnw_action_name increment --es rnw_action_params '{"amount":1}' \
 *    --ei appWidgetId <id>` simulates a tap end-to-end.
 */
object WidgetActions {
    const val ACTION = "com.appsent.widget.ACTION"
    const val EXTRA_NAME = "rnw_action_name"
    const val EXTRA_PARAMS = "rnw_action_params"
}

/** What [WidgetRenderer] needs to wire interactive nodes to PendingIntents:
 *  which widget instance, and which provider receives the broadcast. */
data class ActionContext(
    val appWidgetId: Int,
    val provider: ComponentName,
)
