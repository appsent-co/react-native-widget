package com.appsent.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.drawable.Icon
import java.io.ByteArrayOutputStream
import android.net.Uri
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextUtils
import kotlinx.serialization.json.JsonArray
import android.os.SystemClock
import android.text.Layout
import android.text.SpannableString
import android.text.Spanned
import android.text.style.AlignmentSpan
import android.text.style.LineHeightSpan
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
@androidx.annotation.RequiresApi(31)
class WidgetRenderer(
    private val context: Context,
    private val bitmapBudgetBytes: Int = DEFAULT_BITMAP_BUDGET_BYTES,
) {
    private var widget = "preview"
    private val pkg = context.packageName

    fun render(nodes: List<WidgetNode>, action: ActionContext? = null): RemoteViews {
        widget = action?.let { "${it.provider.shortClassName}#${it.appWidgetId}" } ?: "preview"
        val dm = context.resources.displayMetrics
        // AppWidgetManager limits decoded bitmaps to 1.5 ARGB screens. Reserve
        // space for inline images, then divide the rest across sizes and themes.
        val fraction = bitmapBudgetBytes.toDouble() / DEFAULT_BITMAP_BUDGET_BYTES
        val decodedLimit = minOf(dm.widthPixels.toLong() * dm.heightPixels * 6, 16L * 1024 * 1024)
        sharedTextBytes = ((decodedLimit - DEFAULT_BITMAP_BUDGET_BYTES).coerceAtLeast(0) * fraction).toInt()
        sharedTextTags.clear()
        val pixels = textArea(nodes)
        // Share the parcel budget across all custom text leaves, including small labels.
        val images = WidgetImageDecoder(context, nodes, widget)
        val textBudget = minOf(bitmapBudgetBytes - minOf(images.requestedBytes, bitmapBudgetBytes / 3),
            (pixels * 4).toInt())
        remainingTextBytes = textBudget
        remainingTextPixels = pixels
        images.allocate(bitmapBudgetBytes - textBudget)
        val root = RemoteViews(pkg, R.layout.rnw_root)
        // Launchers can reapply a snapshot to the existing hierarchy.
        root.removeAllViews(R.id.rnw_root)
        rootBackgroundColor(nodes)?.let {
            root.setInt(R.id.rnw_root, "setBackgroundColor", it)
        }
        if (action != null) {
            nodes.filterIsInstance<ElementNode>().firstNotNullOfOrNull {
                (it.props["widgetURL"] as? JsonPrimitive)?.contentOrNull
            }?.let { root.setOnClickPendingIntent(R.id.rnw_root, activityIntent(it, 0)) }
        }
        nodes.forEach { node ->
            val rv = framedNode(node, action, images)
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

    private fun framedNode(node: WidgetNode, action: ActionContext?, images: WidgetImageDecoder): RemoteViews {
        val view = buildNode(node, action, images)
        applyFrame(view, node)
        if (node !is ElementNode || (node.props["accessibilityHidden"] as? JsonPrimitive)?.content != "true") {
            return view
        }
        view.setContentDescription(rootViewIdOf(node), null)
        return RemoteViews(pkg, R.layout.rnw_hidden).apply { addView(R.id.rnw_hidden, view) }
    }

    private fun buildNode(node: WidgetNode, action: ActionContext?, images: WidgetImageDecoder): RemoteViews = when (node) {
        is TextNode -> buildText(node.text, null, null)
        is ElementNode -> when (node.type) {
            "Text" -> buildText(collectText(node), Style.of(node.props), node.props, node.layout, node.tag)
            "Timer" -> buildTimer(node)
            "Image" -> buildImage(node, images)
            else -> buildBox(node, action, images) // View, Button, Link, unknown
        }.also { view ->
            (node.props["accessibilityLabel"] as? JsonPrimitive)?.contentOrNull?.let {
                view.setContentDescription(rootViewIdOf(node), it)
            }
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

    private fun buildBox(node: ElementNode, action: ActionContext?, images: WidgetImageDecoder): RemoteViews {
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
            val childRv = framedNode(child, action, images)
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
        frame: Frame? = null,
        tag: Int = 0,
    ): RemoteViews {
        val ellipsizeMode = (props?.get("ellipsizeMode") as? JsonPrimitive)?.contentOrNull?.lowercase()
        val numberOfLines = (props?.get("numberOfLines") as? JsonPrimitive)?.intOrNull
            ?: (props?.get("numberOfLines") as? JsonPrimitive)?.doubleOrNull?.toInt()
        val runs = props?.get("textRuns") as? JsonArray
        if (runs != null && frame != null && style != null && content.isNotEmpty() &&
            frame.width > 0 && frame.height > 0) {
            return drawRuns(tag, content, style, runs, frame, numberOfLines, ellipsizeMode)
        }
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

    // RemoteViews parcels shared bitmaps by descriptor. Bound decoded memory
    // separately from inline PNG bytes, across all sizes and appearances.
    private val sharedTextTags = mutableSetOf<Int>()
    private var sharedTextBytes = 0
    private var remainingTextBytes = 0
    private var remainingTextPixels = 0f

    private fun textArea(nodes: List<WidgetNode>): Float {
        var area = 0f
        for (node in nodes.filterIsInstance<ElementNode>()) {
            if (node.type != "Text") area += textArea(node.children)
            else if (node.props["textRuns"] is JsonArray) node.layout?.let {
                val d = context.resources.displayMetrics.density
                val width = ceil(it.width * d)
                val height = ceil(it.height * d)
                val pixels = width * height
                if (pixels in 16384f..1000000f && pixels * 4 <= sharedTextBytes &&
                    width <= 4096 && height <= 4096) {
                    sharedTextTags.add(node.tag)
                    sharedTextBytes -= (pixels * 4).toInt()
                } else {
                    area += pixels
                }
            }
        }
        return area
    }

    // A Typeface loaded from app assets cannot be parceled to a launcher TextView.
    private fun drawRuns(
        tag: Int,
        content: String, style: Style, runs: JsonArray, frame: Frame, lines: Int?, mode: String?,
    ): RemoteViews {
        val dm = context.resources.displayMetrics
        fun px(sp: Float) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, sp, dm)
        val width = ceil(frame.width * dm.density).toInt().coerceAtLeast(1)
        val height = ceil(frame.height * dm.density).toInt().coerceAtLeast(1)
        val paint = TextPaint(TextPaint.ANTI_ALIAS_FLAG).apply {
            textSize = px(style.num("fontSize") ?: DEFAULT_FONT_SIZE_SP)
            color = style.color("color") ?: android.graphics.Color.BLACK
            if (android.os.Build.VERSION.SDK_INT >= 35) isElegantTextHeight = true
        }
        val text = SpannableString(content)
        WidgetTextRuns.apply(text, runs, context.assets, ::px)
        style.lineHeight()?.let {
            text.setSpan(LineHeightSpan.Standard(ceil(px(it)).toInt()), 0, text.length,
                Spanned.SPAN_INCLUSIVE_EXCLUSIVE)
        }
        val builder = StaticLayout.Builder.obtain(text, 0, text.length, paint, width)
            .setAlignment(alignmentFor(style.textAlign()) ?: Layout.Alignment.ALIGN_NORMAL)
            .setUseLineSpacingFromFallbacks(true)
        if (lines != null && lines > 0) {
            builder.setMaxLines(lines)
            if (mode != "clip") builder.setEllipsize(when {
                lines == 1 && mode == "head" -> TextUtils.TruncateAt.START
                lines == 1 && mode == "middle" -> TextUtils.TruncateAt.MIDDLE
                else -> TextUtils.TruncateAt.END
            })
        }
        val layout = builder.build()
        val pixels = width.toFloat() * height
        val views = RemoteViews(pkg, R.layout.rnw_text_runs)
        views.setContentDescription(R.id.rnw_text, content)

        // Keep large runs at the measured resolution when a shared buffer
        // fits. Small labels are cheaper inline than a file descriptor each.
        if (tag in sharedTextTags) {
            val full = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
            layout.draw(Canvas(full))
            val shared = full.asShared()
            if (shared !== full) full.recycle()
            views.setImageViewBitmap(R.id.rnw_text, shared)
            return views
        }

        // Text on a transparent background compresses well. Send full-density PNG
        // data when possible, reserving space for later labels in this variant.
        val share = (pixels / remainingTextPixels.coerceAtLeast(pixels)) * remainingTextBytes
        remainingTextPixels -= pixels
        if (pixels <= 1_000_000 && width <= 4096 && height <= 4096 && pixels * 4 > share) {
            // Fit the encoded glyphs, not the mostly transparent ARGB rectangle.
            // Re-rasterize at the estimated scale to preserve thin strokes.
            var factor = 1f
            repeat(4) {
                val w = (width * factor).toInt().coerceAtLeast(1)
                val h = (height * factor).toInt().coerceAtLeast(1)
                val full = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
                layout.draw(Canvas(full).apply { scale(w.toFloat() / width, h.toFloat() / height) })
                val encoded = ByteArrayOutputStream()
                val ok = full.compress(Bitmap.CompressFormat.PNG, 100, encoded)
                full.recycle()
                if (ok && encoded.size() <= share) {
                    val data = encoded.toByteArray()
                    remainingTextBytes -= data.size
                    views.setImageViewIcon(R.id.rnw_text, Icon.createWithData(data, 0, data.size))
                    if (w < width || h < height) {
                        android.util.Log.w("rnwidget", "$widget Text#$tag ${width}x$height -> ${w}x$h")
                    }
                    return views
                }
                factor *= 0.94f * kotlin.math.sqrt(share / encoded.size().coerceAtLeast(1)).coerceAtMost(1f)
            }
        }

        val scale = kotlin.math.sqrt(share / (4f * pixels)).coerceAtMost(1f)
        val bitmap = Bitmap.createBitmap((width * scale).toInt().coerceIn(1, 4096),
            (height * scale).toInt().coerceIn(1, 4096), Bitmap.Config.ARGB_8888)
        if (bitmap.width < width || bitmap.height < height) {
            android.util.Log.w("rnwidget", "$widget Text#$tag ${width}x$height -> ${bitmap.width}x${bitmap.height}")
        }
        remainingTextBytes = (remainingTextBytes - bitmap.allocationByteCount).coerceAtLeast(0)
        val canvas = Canvas(bitmap)
        canvas.scale(bitmap.width.toFloat() / width, bitmap.height.toFloat() / height)
        layout.draw(canvas)
        views.setImageViewBitmap(R.id.rnw_text, bitmap)
        return views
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
        if (weight == null && align == null && lineHeight == null && style.str("textDecorationLine") == null) return content

        val spannable = SpannableString(content)
        val len = spannable.length
        WidgetTextRuns.decorate(spannable, style, 0, len)

        WidgetFont.forWeight(weight).span()?.let { span ->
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

    private fun alignmentFor(align: String?): Layout.Alignment? = when (align) {
        "center" -> Layout.Alignment.ALIGN_CENTER
        "right" -> Layout.Alignment.ALIGN_OPPOSITE
        "left" -> Layout.Alignment.ALIGN_NORMAL
        else -> null
    }

    private fun buildImage(node: ElementNode, images: WidgetImageDecoder): RemoteViews {
        val resizeMode = (node.props["resizeMode"] as? JsonPrimitive)?.contentOrNull
        val rv = RemoteViews(pkg, imageLayoutFor(resizeMode))

        Style.of(node.props).borderRadius()?.let { radius ->
            rv.setViewOutlinePreferredRadius(
                R.id.rnw_image,
                radius,
                TypedValue.COMPLEX_UNIT_DIP,
            )
        }

        images.decode(node)?.let { rv.setImageViewBitmap(R.id.rnw_image, it) }
        return rv
    }

    private fun imageLayoutFor(resizeMode: String?): Int = when (resizeMode) {
        "contain" -> R.layout.rnw_image_contain
        "stretch" -> R.layout.rnw_image_stretch
        "center" -> R.layout.rnw_image_center
        else -> R.layout.rnw_image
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
            data = Uri.parse("rnw://w/${action.appWidgetId}/a/$tag/${action.appearance}")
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

    internal companion object {
        /** Keep total decoded bitmaps per RemoteViews safely below Android's
         *  1 MB Binder transaction limit (leaving room for views + Parcel overhead). */
        const val DEFAULT_BITMAP_BUDGET_BYTES = 512 * 1024
        /** Floor per responsive variant when dividing budget across `SizeF` entries. */
        const val MIN_VARIANT_BITMAP_BUDGET_BYTES = 128 * 1024
    }
}
