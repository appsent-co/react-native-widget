package com.appsent.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.RemoteViews
import com.appsent.widget.model.ElementNode
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

@androidx.annotation.RequiresApi(31)
internal class InteractionHandler(private val context: Context) {
    fun wireInteraction(rv: RemoteViews, node: ElementNode, action: ActionContext) {
        when (node.type) {
            "Button" -> actionDescriptor(node)?.let { (name, params) ->
                rv.setOnClickPendingIntent(
                    R.id.rnw_container,
                    broadcastIntent(name, params, node.tag, action),
                )
            }
            "Link" -> urlOf(node)?.let { url ->
                rv.setOnClickPendingIntent(
                    R.id.rnw_container,
                    activityIntent(url, node.tag),
                )
            }
        }
    }

    /** Broadcast PendingIntent -> non-exported [WidgetActionReceiver] ->
     *  serialized executor -> Hermes action -> diff-merged storage -> rerender. */
    private fun broadcastIntent(
        name: String,
        params: String,
        tag: Int,
        action: ActionContext,
    ): PendingIntent {
        val intent = Intent(WidgetActions.ACTION).apply {
            component = ComponentName(context, WidgetActionReceiver::class.java)
            putExtra(WidgetActions.EXTRA_NAME, name)
            putExtra(WidgetActions.EXTRA_PARAMS, params)
            putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, action.appWidgetId)
            putExtra(WidgetActions.EXTRA_PROVIDER, action.provider.flattenToString())
            data = Uri.parse("rnw://w/${action.appWidgetId}/a/$tag/${action.appearance}")
        }
        return PendingIntent.getBroadcast(
            context,
            tag,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    fun activityIntent(url: String, tag: Int): PendingIntent {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
        return PendingIntent.getActivity(
            context,
            tag,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    private fun actionDescriptor(node: ElementNode): Pair<String, String>? {
        val action = node.props["action"] as? JsonObject ?: return null
        val name = (action["name"] as? JsonPrimitive)?.contentOrNull ?: return null
        val params = action["params"]?.toString() ?: "{}"
        return name to params
    }

    private fun urlOf(node: ElementNode): String? =
        (node.props["url"] as? JsonPrimitive)?.contentOrNull
}
