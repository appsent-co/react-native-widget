package com.appsent.widget

import android.content.res.AssetManager
import android.graphics.Typeface
import android.text.SpannableString
import android.text.Spanned
import android.text.style.AbsoluteSizeSpan
import android.text.style.ForegroundColorSpan
import android.text.style.TypefaceSpan
import android.util.LruCache
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.math.roundToInt

/** The exact same metric spans feed Yoga and the bitmap sent to the launcher. */
@androidx.annotation.RequiresApi(31)
internal object WidgetTextRuns {
    private val faces = LruCache<String, Typeface>(32)

    private fun font(assets: AssetManager?, style: Style): Typeface {
        val name = style.str("fontFamily")
        if (assets != null && name != null && '/' !in name) {
            faces.get(name)?.let { return it }
            for (ext in listOf("ttf", "otf")) {
                val face = runCatching {
                    Typeface.createFromAsset(assets, "rnw_fonts/$name.$ext")
                }.getOrNull() ?: continue
                faces.put(name, face)
                return face
            }
        }
        return WidgetFont.forWeight(style.fontWeight()).typeface()
    }

    fun decorate(text: SpannableString, style: Style, start: Int, end: Int) {
        val line = style.str("textDecorationLine") ?: return
        if (line == "underline" || line == "underline line-through") {
            text.setSpan(android.text.style.UnderlineSpan(), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        if (line == "line-through" || line == "underline line-through") {
            text.setSpan(android.text.style.StrikethroughSpan(), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
    }

    fun apply(text: SpannableString, runs: JsonArray, assets: AssetManager?, pixels: (Float) -> Float) {
        var start = 0
        for (item in runs) {
            val run = item as? JsonObject ?: continue
            val value = (run["text"] as? JsonPrimitive)?.content ?: continue
            val end = start + value.length
            if (end > text.length) return
            val style = Style.of(run)
            fun span(value: Any) = text.setSpan(value, start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            decorate(text, style, start, end)
            span(TypefaceSpan(font(assets, style)))
            style.num("fontSize")?.takeIf { it > 0 }?.let {
                span(AbsoluteSizeSpan(pixels(it).roundToInt().coerceAtLeast(1)))
            }
            style.color("color")?.let { span(ForegroundColorSpan(it)) }
            start = end
        }
    }
}
