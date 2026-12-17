package com.appsent.widget

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.floatOrNull

/**
 * Reader over the `style` object inside a node's props, exposing the supported RN
 * style subset (colors, typography, borderRadius, layout).
 */
class Style(private val style: JsonObject?) {

    fun num(key: String): Float? =
        (style?.get(key) as? JsonPrimitive)?.floatOrNull

    /** RN `borderRadius` in dp, or null when absent / non-positive. */
    fun borderRadius(): Float? = num("borderRadius")?.takeIf { it > 0f }

    fun str(key: String): String? {
        val prim = style?.get(key) as? JsonPrimitive ?: return null
        if (prim.isString) return prim.content
        return null
    }

    /** RN `fontWeight` as normalized string ("100".."900", "bold", "semibold",
     *  etc.), accepting both string and numeric JSON values. */
    fun fontWeight(): String? {
        val prim = style?.get("fontWeight") as? JsonPrimitive ?: return null
        return prim.content.trim().lowercase().takeIf { it.isNotEmpty() }
    }

    /** RN `textAlign` ("left" | "center" | "right" | "justify" | "auto"). */
    fun textAlign(): String? = str("textAlign")?.trim()?.lowercase()

    /** RN `lineHeight` in sp/dp, or null when absent / non-positive. */
    fun lineHeight(): Float? = num("lineHeight")?.takeIf { it > 0f }

    /**
     * Read a color style key. Colors are resolved in JS to canonical
     * `rgba(r,g,b,a)` before crossing to native.
     */
    fun color(key: String): Int? {
        val raw = str(key) ?: return null
        return parseRgba(raw)
    }

    val flexDirection: String get() = str("flexDirection") ?: "column"
    val isAbsolute: Boolean get() = str("position") == "absolute"

    companion object {
        fun of(props: JsonObject): Style = Style(props["style"] as? JsonObject)

        private val RGBA = Regex(
            """^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)$""",
        )

        /** Parse the canonical `rgba(r,g,b,a)` form to an Android ARGB Int. */
        fun parseRgba(raw: String): Int? {
            val m = RGBA.matchEntire(raw.trim()) ?: return null
            val r = m.groupValues[1].toInt().coerceIn(0, 255)
            val g = m.groupValues[2].toInt().coerceIn(0, 255)
            val b = m.groupValues[3].toInt().coerceIn(0, 255)
            val a = (m.groupValues[4].toFloatOrNull() ?: return null).coerceIn(0f, 1f)
            val alpha = Math.round(a * 255f).coerceIn(0, 255)
            return (alpha shl 24) or (r shl 16) or (g shl 8) or b
        }
    }
}
