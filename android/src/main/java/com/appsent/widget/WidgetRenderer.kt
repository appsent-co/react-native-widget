package com.appsent.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import android.graphics.Typeface
import android.net.Uri
import android.os.SystemClock
import android.text.Layout
import android.text.SpannableString
import android.text.Spanned
import android.text.style.AlignmentSpan
import android.text.style.LineHeightSpan
import android.text.style.StyleSpan
import android.text.style.TypefaceSpan
import android.util.Base64
import android.util.TypedValue
import android.widget.RemoteViews
import com.appsent.widget.model.ElementNode
import com.appsent.widget.model.Frame
import com.appsent.widget.model.TextNode
import com.appsent.widget.model.WidgetNode
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlin.math.ceil

/**
 * Translates a serialized widget tree into a [RemoteViews] hierarchy, the only
 * thing the launcher can render.
 *
 * Layout is driven by the Yoga pass (with native `StaticLayout` measurement via
 * `YGNodeSetMeasureFunc`): every node carries a computed [Frame] (dp, relative
 * to its parent). Both containers AND `Text` nodes have their Yoga width/height
 * stamped onto RemoteViews so wrapping, `textAlign`, `numberOfLines`, and
 * ellipsis match layout accurately. (`Timer` stays wrap_content so self-ticking
 * digits never clip.)
 *
 * Button PendingIntents target the non-exported [WidgetActionReceiver] so
 * third-party apps cannot forge `com.appsent.widget.ACTION` broadcasts.
 */
class WidgetRenderer(private val context: Context) {
    private val pkg = context.packageName

    fun render(nodes: List<WidgetNode>, action: ActionContext? = null): RemoteViews {
        val root = RemoteViews(pkg, R.layout.rnw_root)
        rootBackgroundColor(nodes)?.let {
            root.setInt(R.id.rnw_root, "setBackgroundColor", it)
        }
        nodes.forEach { node ->
            val rv = buildNode(node, action)
            applyFrame(rv, node)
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

    private fun buildNode(node: WidgetNode, action: ActionContext?): RemoteViews = when (node) {
        is TextNode -> buildText(node.text, null, null)
        is ElementNode -> when (node.type) {
            "Text" -> buildText(collectText(node), Style.of(node.props), node.props)
            "Timer" -> buildTimer(node)
            "Image" -> buildImage(node)
            else -> buildBox(node, action) // View, Button, Link, unknown
        }
    }

    private fun buildTimer(node: ElementNode): RemoteViews {
        val rv = RemoteViews(pkg, R.layout.rnw_timer)
        val style = Style.of(node.props)
        style.color("color")?.let { rv.setTextColor(R.id.rnw_timer, it) }
        rv.setTextViewTextSize(
            R.id.rnw_timer,
            TypedValue.COMPLEX_UNIT_SP,
            style.num("fontSize") ?: DEFAULT_FONT_SIZE_SP,
        )

        val nowEpoch = System.currentTimeMillis()
        val nowElapsed = SystemClock.elapsedRealtime()
        val to = epochMs(node, "to")
        val from = epochMs(node, "from")

        when {
            to != null -> {
                rv.setChronometer(R.id.rnw_timer, nowElapsed + (to - nowEpoch), null, true)
                rv.setChronometerCountDown(R.id.rnw_timer, true)
            }
            from != null -> {
                rv.setChronometer(R.id.rnw_timer, nowElapsed - (nowEpoch - from), null, true)
                rv.setChronometerCountDown(R.id.rnw_timer, false)
            }
            else -> {
                rv.setChronometer(R.id.rnw_timer, nowElapsed, null, false)
            }
        }
        return rv
    }

    private fun epochMs(node: ElementNode, key: String): Long? =
        (node.props[key] as? JsonPrimitive)?.doubleOrNull?.toLong()

    private fun buildBox(node: ElementNode, action: ActionContext?): RemoteViews {
        val rv = RemoteViews(pkg, R.layout.rnw_box)
        val style = Style.of(node.props)
        style.color("backgroundColor")?.let {
            rv.setInt(R.id.rnw_container, "setBackgroundColor", it)
        }
        style.borderRadius()?.let { radius ->
            rv.setViewOutlinePreferredRadius(
                R.id.rnw_container,
                radius,
                TypedValue.COMPLEX_UNIT_DIP,
            )
        }
        node.children.forEach { child ->
            val childRv = buildNode(child, action)
            applyFrame(childRv, child)
            rv.addView(R.id.rnw_container, childRv)
        }
        if (action != null) wireInteraction(rv, node, action)
        return rv
    }

    /**
     * Build a styled TextView RemoteViews supporting `color`, `fontSize` (SP,
     * honoring Android `fontScale`), `fontWeight`, `textAlign`, `lineHeight`,
     * `numberOfLines`, and `ellipsizeMode`.
     *
     * Uses ParcelableSpans (`StyleSpan`, `TypefaceSpan(family)`,
     * `AlignmentSpan.Standard`, `LineHeightSpan.Standard`) so every styling
     * attribute survives RemoteViews binder IPC on API 31+ without calling
     * non-remotable `TextView` methods.
     */
    private fun buildText(
        content: String,
        style: Style?,
        props: JsonObject?,
    ): RemoteViews {
        val ellipsizeMode = (props?.get("ellipsizeMode") as? JsonPrimitive)?.contentOrNull?.lowercase()
        val numberOfLines = (props?.get("numberOfLines") as? JsonPrimitive)?.intOrNull
            ?: (props?.get("numberOfLines") as? JsonPrimitive)?.doubleOrNull?.toInt()
        val rv = RemoteViews(pkg, textLayoutFor(ellipsizeMode, numberOfLines))

        val styledText: CharSequence = buildStyledCharSequence(content, style)
        rv.setTextViewText(R.id.rnw_text, styledText)

        style?.color("color")?.let { rv.setTextColor(R.id.rnw_text, it) }
        // Always stamp fontSize (defaulting to 14sp) so launcher theme defaults
        // (often 15-16sp) never clip text measured at 14sp by RnwTextMeasurer.
        rv.setTextViewTextSize(
            R.id.rnw_text,
            TypedValue.COMPLEX_UNIT_SP,
            style?.num("fontSize") ?: DEFAULT_FONT_SIZE_SP,
        )

        if (numberOfLines != null && numberOfLines > 0) {
            rv.setInt(R.id.rnw_text, "setMaxLines", numberOfLines)
        }
        return rv
    }

    private fun textLayoutFor(ellipsizeMode: String?, numberOfLines: Int?): Int = when (ellipsizeMode) {
        "head" -> if (numberOfLines == 1) R.layout.rnw_text_start_single else R.layout.rnw_text_start
        "middle" -> if (numberOfLines == 1) R.layout.rnw_text_middle_single else R.layout.rnw_text_middle
        "clip" -> R.layout.rnw_text_clip
        else -> R.layout.rnw_text // "tail" + default -> android:ellipsize="end"
    }

    private fun buildStyledCharSequence(content: String, style: Style?): CharSequence {
        if (style == null || content.isEmpty()) return content
        val weight = style.fontWeight()
        val align = style.textAlign()
        val lineHeight = style.lineHeight()
        if (weight == null && align == null && lineHeight == null) return content

        val spannable = SpannableString(content)
        val len = spannable.length

        // Weight span (ParcelableSpans only so IPC to launcher preserves them).
        weightSpanFor(weight)?.let { span ->
            spannable.setSpan(span, 0, len, Spanned.SPAN_INCLUSIVE_EXCLUSIVE)
        }

        // Alignment span (honored within the Yoga-stamped TextView width).
        alignmentFor(align)?.let { layoutAlign ->
            spannable.setSpan(
                AlignmentSpan.Standard(layoutAlign),
                0,
                len,
                Spanned.SPAN_INCLUSIVE_EXCLUSIVE,
            )
        }

        // Line height span (scaled by sp -> px to match fontScale & StaticLayout).
        if (lineHeight != null && lineHeight > 0f) {
            val px = ceil(
                TypedValue.applyDimension(
                    TypedValue.COMPLEX_UNIT_SP,
                    lineHeight,
                    context.resources.displayMetrics,
                ).toDouble(),
            ).toInt()
            if (px > 0) {
                spannable.setSpan(
                    LineHeightSpan.Standard(px),
                    0,
                    len,
                    Spanned.SPAN_INCLUSIVE_EXCLUSIVE,
                )
            }
        }
        return spannable
    }

    private fun weightSpanFor(weight: String?): Any? = when (weight) {
        null, "normal", "regular", "400" -> null
        "100", "ultralight", "200", "thin" -> TypefaceSpan("sans-serif-thin")
        "300", "light" -> TypefaceSpan("sans-serif-light")
        "500", "medium" -> TypefaceSpan("sans-serif-medium")
        "600", "semibold", "700", "bold" -> StyleSpan(Typeface.BOLD)
        "800", "heavy", "900", "black" -> TypefaceSpan("sans-serif-black")
        else -> {
            val n = weight.toIntOrNull()
            when {
                n == null -> null
                n >= 800 -> TypefaceSpan("sans-serif-black")
                n >= 600 -> StyleSpan(Typeface.BOLD)
                n >= 500 -> TypefaceSpan("sans-serif-medium")
                n <= 200 -> TypefaceSpan("sans-serif-thin")
                n <= 300 -> TypefaceSpan("sans-serif-light")
                else -> null
            }
        }
    }

    private fun alignmentFor(align: String?): Layout.Alignment? = when (align) {
        "center" -> Layout.Alignment.ALIGN_CENTER
        "right" -> Layout.Alignment.ALIGN_OPPOSITE
        "left" -> Layout.Alignment.ALIGN_NORMAL
        else -> null
    }

    private fun buildImage(node: ElementNode): RemoteViews {
        val resizeMode = (node.props["resizeMode"] as? JsonPrimitive)?.contentOrNull
        val rv = RemoteViews(pkg, imageLayoutFor(resizeMode))

        Style.of(node.props).borderRadius()?.let { radius ->
            rv.setViewOutlinePreferredRadius(
                R.id.rnw_image,
                radius,
                TypedValue.COMPLEX_UNIT_DIP,
            )
        }

        decodeImageBitmap(node)?.let { bmp ->
            rv.setImageViewBitmap(R.id.rnw_image, bmp)
        }
        return rv
    }

    private fun imageLayoutFor(resizeMode: String?): Int = when (resizeMode) {
        "contain" -> R.layout.rnw_image_contain
        "stretch" -> R.layout.rnw_image_stretch
        "center" -> R.layout.rnw_image_center
        else -> R.layout.rnw_image
    }

    private fun decodeImageBitmap(node: ElementNode): android.graphics.Bitmap? {
        val source = node.props["source"] as? JsonObject ?: return null
        val uri = (source["uri"] as? JsonPrimitive)?.contentOrNull ?: return null
        if (!uri.startsWith("data:")) return null

        val marker = ";base64,"
        val idx = uri.indexOf(marker)
        if (idx < 0) return null
        val b64 = uri.substring(idx + marker.length)
        if (b64.isEmpty()) return null

        return try {
            val bytes = Base64.decode(b64, Base64.DEFAULT)
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
        } catch (_: IllegalArgumentException) {
            null
        }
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

    private fun collectText(node: ElementNode): String = buildString {
        node.children.forEach { child ->
            when (child) {
                is TextNode -> append(child.text)
                is ElementNode -> append(collectText(child))
            }
        }
    }

    private companion object {
        const val DEFAULT_FONT_SIZE_SP = 14f
    }
}
