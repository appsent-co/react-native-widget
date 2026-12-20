package com.appsent.widget

import android.content.Context
import android.util.TypedValue
import android.widget.RemoteViews
import com.appsent.widget.model.ElementNode
import com.appsent.widget.model.Frame
import com.appsent.widget.model.TextNode
import com.appsent.widget.model.WidgetNode
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/** One render owns one resource budget. No state survives a render call. */
@androidx.annotation.RequiresApi(31)
internal class WidgetRenderContext(
    val context: Context,
    val action: ActionContext?,
    private val nodes: List<WidgetNode>,
    bitmapBudgetBytes: Int,
) {
    val pkg = context.packageName
    val interactions = InteractionHandler(context)
    private val widget = action?.let { "${it.provider.shortClassName}#${it.appWidgetId}" } ?: "preview"
    val images = WidgetImageDecoder(context, nodes, widget)
    private val budget = BitmapBudget(context, nodes, images, bitmapBudgetBytes)
    val textBitmaps = TextBitmapRenderer(context, widget, budget)

    fun renderRoot(): RemoteViews {
        val root = RemoteViews(pkg, R.layout.rnw_root)
        // Launchers can reapply a snapshot to the existing hierarchy.
        root.removeAllViews(R.id.rnw_root)
        rootBackgroundColor(nodes)?.let {
            root.setInt(R.id.rnw_root, "setBackgroundColor", it)
        }
        if (action != null) {
            nodes.filterIsInstance<ElementNode>().firstNotNullOfOrNull {
                (it.props["widgetURL"] as? JsonPrimitive)?.contentOrNull
            }?.let { root.setOnClickPendingIntent(R.id.rnw_root, interactions.activityIntent(it, 0)) }
        }
        nodes.forEach { node ->
            val rv = framedNode(node)
            root.addView(R.id.rnw_root, rv)
        }
        return root
    }

    private fun rootBackgroundColor(nodes: List<WidgetNode>): Int? {
        for (node in nodes) {
            if (node is ElementNode) {
                Style.of(node.props).color("backgroundColor")?.let { return it }
            }
        }
        return null
    }

    fun framedNode(node: WidgetNode): RemoteViews {
        val view = buildNode(node)
        applyFrame(view, node)
        if (node !is ElementNode || (node.props["accessibilityHidden"] as? JsonPrimitive)?.content != "true") {
            return view
        }
        view.setContentDescription(rootViewIdOf(node), null)
        return RemoteViews(pkg, R.layout.rnw_hidden).apply { addView(R.id.rnw_hidden, view) }
    }

    private fun buildNode(node: WidgetNode): RemoteViews = when (node) {
        is TextNode -> buildText(node.text, null, null)
        is ElementNode -> when (node.type) {
            "Text" -> buildText(node)
            "Timer" -> buildTimer(node)
            "Image" -> buildImage(node)
            else -> buildBox(node) // View, Button, Link, unknown
        }.also { view ->
            (node.props["accessibilityLabel"] as? JsonPrimitive)?.contentOrNull?.let {
                view.setContentDescription(rootViewIdOf(node), it)
            }
        }
    }

    /**
     * Place [node] at its Yoga frame within the parent FrameLayout: left/top via
     * margins, plus explicit width/height for containers, Images, AND Text
     * leaves (measured natively via StaticLayout so wrapping, textAlign, and
     * ellipsize operate inside the exact Yoga box). Only [Timer] keeps
     * wrap_content so self-ticking digits never clip.
     */
    @Suppress("DEPRECATION")
    private fun applyFrame(rv: RemoteViews, node: WidgetNode) {
        val frame: Frame = node.layout ?: return
        val viewId = rootViewIdOf(node)
        rv.setViewLayoutMargin(viewId, RemoteViews.MARGIN_LEFT, frame.left, TypedValue.COMPLEX_UNIT_DIP)
        rv.setViewLayoutMargin(viewId, RemoteViews.MARGIN_TOP, frame.top, TypedValue.COMPLEX_UNIT_DIP)
        if (!isTimer(node)) {
            rv.setViewLayoutWidth(viewId, frame.width, TypedValue.COMPLEX_UNIT_DIP)
            rv.setViewLayoutHeight(viewId, frame.height, TypedValue.COMPLEX_UNIT_DIP)
        }
    }

    private fun isTextLeaf(node: WidgetNode): Boolean =
        node is TextNode || (node is ElementNode && node.type == "Text")

    private fun isTimer(node: WidgetNode): Boolean =
        node is ElementNode && node.type == "Timer"

    private fun isImage(node: WidgetNode): Boolean =
        node is ElementNode && node.type == "Image"

    private fun rootViewIdOf(node: WidgetNode): Int = when {
        isTimer(node) -> R.id.rnw_timer
        isImage(node) -> R.id.rnw_image
        isTextLeaf(node) -> R.id.rnw_text
        else -> R.id.rnw_container
    }
}
