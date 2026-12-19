package com.appsent.widget

import android.content.ComponentName

/**
 * Broadcast contract for widget action taps. The adapter ([WidgetRenderer])
 * builds a `getBroadcast` PendingIntent with [ACTION] + these extras targeting
 * the non-exported [WidgetActionReceiver], which runs the handler serially on
 * [WidgetExecutors.actionExecutor], diff-merges state, and re-renders the
 * target widget provider ([EXTRA_PROVIDER]).
 */
object WidgetActions {
    const val ACTION = "com.appsent.widget.ACTION"
    const val EXTRA_NAME = "rnw_action_name"
    const val EXTRA_PARAMS = "rnw_action_params"
    const val EXTRA_PROVIDER = "rnw_provider_component"
}

/** What [WidgetRenderer] needs to wire interactive nodes to PendingIntents:
 *  which widget instance, and which provider owns the widget. */
data class ActionContext(
    val appWidgetId: Int,
    val provider: ComponentName,
    val appearance: String = "default",
)
