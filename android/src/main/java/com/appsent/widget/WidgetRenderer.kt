package com.appsent.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.TypedValue
import android.widget.RemoteViews
import com.appsent.widget.model.ElementNode
import com.appsent.widget.model.Frame
import com.appsent.widget.model.TextNode
import com.appsent.widget.model.WidgetNode
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/**
 * Translates a serialized widget tree into a [RemoteViews] hierarchy, the only
 * thing the launcher can render.
 *
 * Layout is driven by the JS-side Yoga pass (src/layout): every node carries a
 * computed [Frame] (dp, relative to its parent), so the adapter is a single
 * path — each container is a FrameLayout, each `Text` a TextView, and every node
 * is *placed* at its frame via left/top margins + width/height (API 31+
 * setters). Yoga already folded padding/margin/justify/align/gap into the
 * frames, so the adapter applies only position, size, and visual styles.
 *
 * Interaction (Phase 2): a `Button` with an `action` prop and a `Link` with a
 * `url` get a `setOnClickPendingIntent`. Wiring requires an [ActionContext]
 * (which widget + which provider); without it (e.g. a render-only smoke) the
 * views are built but inert.
 */
class WidgetRenderer(private val context: Context) {
    private val pkg = context.packageName

    fun render(nodes: List<WidgetNode>, action: ActionContext? = null): RemoteViews {
        val root = RemoteViews(pkg, R.layout.rnw_root)
        nodes.forEach { node ->
            val rv = buildNode(node, action)
            applyFrame(rv, node)
            root.addView(R.id.rnw_root, rv)
        }
        return root
    }

    private fun buildNode(node: WidgetNode, action: ActionContext?): RemoteViews = when (node) {
        is TextNode -> buildText(node.text, null)
        is ElementNode -> when (node.type) {
            "Text" -> buildText(collectText(node), Style.of(node.props))
            else -> buildBox(node, action) // View, Button, Link, (Toggle), unknown
        }
    }

    /** Every container is a FrameLayout; children are placed by their frames.
     *  Button/Link additionally get a click PendingIntent. */
    private fun buildBox(node: ElementNode, action: ActionContext?): RemoteViews {
        val rv = RemoteViews(pkg, R.layout.rnw_box)
        Style.of(node.props).color("backgroundColor")?.let {
            rv.setInt(R.id.rnw_container, "setBackgroundColor", it)
        }
        node.children.forEach { child ->
            val childRv = buildNode(child, action)
            applyFrame(childRv, child)
            rv.addView(R.id.rnw_container, childRv)
        }
        if (action != null) wireInteraction(rv, node, action)
        return rv
    }

    private fun buildText(content: String, style: Style?): RemoteViews {
        val rv = RemoteViews(pkg, R.layout.rnw_text)
        rv.setTextViewText(R.id.rnw_text, content)
        if (style != null) {
            style.color("color")?.let { rv.setTextColor(R.id.rnw_text, it) }
            style.num("fontSize")?.let {
                rv.setTextViewTextSize(R.id.rnw_text, TypedValue.COMPLEX_UNIT_SP, it)
            }
        }
        return rv
    }

    // --- interaction ---------------------------------------------------------

    private fun wireInteraction(rv: RemoteViews, node: ElementNode, action: ActionContext) {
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
            // "Toggle" -> native Switch + setOnCheckedChangeResponse (next).
        }
    }

    /** Broadcast PendingIntent → the widget's provider → one-shot Hermes runs
     *  the action. Unique `data` Uri so each node's intent is distinct. */
    private fun broadcastIntent(
        name: String,
        params: String,
        tag: Int,
        action: ActionContext,
    ): PendingIntent {
        val intent = Intent(WidgetActions.ACTION).apply {
            component = action.provider
            putExtra(WidgetActions.EXTRA_NAME, name)
            putExtra(WidgetActions.EXTRA_PARAMS, params)
            putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, action.appWidgetId)
            data = Uri.parse("rnw://w/${action.appWidgetId}/a/$tag")
        }
        return PendingIntent.getBroadcast(
            context,
            tag,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    private fun activityIntent(url: String, tag: Int): PendingIntent {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
        return PendingIntent.getActivity(
            context,
            tag,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    /** Pull `{name, params}` out of a Button's serialized `action` prop. */
    private fun actionDescriptor(node: ElementNode): Pair<String, String>? {
        val action = node.props["action"] as? JsonObject ?: return null
        val name = (action["name"] as? JsonPrimitive)?.contentOrNull ?: return null
        val params = action["params"]?.toString() ?: "{}"
        return name to params
    }

    private fun urlOf(node: ElementNode): String? =
        (node.props["url"] as? JsonPrimitive)?.contentOrNull

    // --- layout + styling ----------------------------------------------------

    /**
     * Place [node] at its Yoga frame within the parent FrameLayout: left/top via
     * margins, plus an explicit size for containers. Text leaves keep
     * wrap_content (their frame only fed sibling layout).
     *
     * RemoteViews.MARGIN_* ints are marked obsolete but function on API 31+.
     */
    @Suppress("DEPRECATION")
    private fun applyFrame(rv: RemoteViews, node: WidgetNode) {
        val frame: Frame = node.layout ?: return
        val viewId = rootViewIdOf(node)
        rv.setViewLayoutMargin(viewId, RemoteViews.MARGIN_LEFT, frame.left, TypedValue.COMPLEX_UNIT_DIP)
        rv.setViewLayoutMargin(viewId, RemoteViews.MARGIN_TOP, frame.top, TypedValue.COMPLEX_UNIT_DIP)
        if (!isTextLeaf(node)) {
            rv.setViewLayoutWidth(viewId, frame.width, TypedValue.COMPLEX_UNIT_DIP)
            rv.setViewLayoutHeight(viewId, frame.height, TypedValue.COMPLEX_UNIT_DIP)
        }
    }

    private fun isTextLeaf(node: WidgetNode): Boolean =
        node is TextNode || (node is ElementNode && node.type == "Text")

    /** The id of a node's outermost view (where layout params live). */
    private fun rootViewIdOf(node: WidgetNode): Int =
        if (isTextLeaf(node)) R.id.rnw_text else R.id.rnw_container

    private fun collectText(node: ElementNode): String = buildString {
        node.children.forEach { child ->
            when (child) {
                is TextNode -> append(child.text)
                is ElementNode -> append(collectText(child)) // nested <Text>
            }
        }
    }
}
