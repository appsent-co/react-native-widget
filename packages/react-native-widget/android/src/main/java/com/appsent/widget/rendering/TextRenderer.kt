package com.appsent.widget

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
import kotlin.math.ceil
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull

@androidx.annotation.RequiresApi(31)
internal fun WidgetRenderContext.buildText(node: ElementNode): RemoteViews {
    val runs = node.props["textRuns"] as? JsonArray
    val content = runs?.takeIf { it.isNotEmpty() }?.joinToString("") {
        ((it as? JsonObject)?.get("text") as? JsonPrimitive)?.contentOrNull ?: ""
    } ?: collectText(node)
    return buildText(content, Style.of(node.props), node.props, node.layout, node.tag)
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
@androidx.annotation.RequiresApi(31)
internal fun WidgetRenderContext.buildText(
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
        return textBitmaps.drawRuns(tag, content, style, runs, frame, numberOfLines, ellipsizeMode)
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

private fun textLayoutFor(ellipsizeMode: String?, numberOfLines: Int?): Int = when (ellipsizeMode) {
    "head" -> if (numberOfLines == 1) R.layout.rnw_text_start_single else R.layout.rnw_text_start
    "middle" -> if (numberOfLines == 1) R.layout.rnw_text_middle_single else R.layout.rnw_text_middle
    "clip" -> R.layout.rnw_text_clip
    else -> R.layout.rnw_text // "tail" + default -> android:ellipsize="end"
}

private fun WidgetRenderContext.buildStyledCharSequence(content: String, style: Style?): CharSequence {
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

internal fun alignmentFor(align: String?): Layout.Alignment? = when (align) {
    "center" -> Layout.Alignment.ALIGN_CENTER
    "right" -> Layout.Alignment.ALIGN_OPPOSITE
    "left" -> Layout.Alignment.ALIGN_NORMAL
    else -> null
}

private fun collectText(node: ElementNode): String = buildString {
    node.children.forEach { child ->
        when (child) {
            is TextNode -> append(child.text)
            is ElementNode -> append(collectText(child))
        }
    }
}
