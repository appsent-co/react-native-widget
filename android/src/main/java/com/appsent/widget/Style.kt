package com.appsent.widget

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.floatOrNull

/**
 * Reader over the `style` object inside a node's props, exposing the supported RN
 * style subset. Values are RN units (dp for sizes, sp for font size) — the renderer
 * passes them to RemoteViews with the matching TypedValue.COMPLEX_UNIT_*.
 */
class Style(private val style: JsonObject?) {

    fun num(key: String): Float? =
        (style?.get(key) as? JsonPrimitive)?.floatOrNull

    /**
     * RN `borderRadius` in dp, or null when absent / non-positive. A 0 or missing
     * radius leaves the box square, matching iOS which only clips when radius > 0.
     */
    fun borderRadius(): Float? = num("borderRadius")?.takeIf { it > 0f }

    fun str(key: String): String? {
        val prim = style?.get(key) as? JsonPrimitive ?: return null
        if (prim.isString) return prim.content
        return null
    }

    /**
     * Read a color style key. Colors are resolved in JS: every input — hex, named,
     * shorthand — is normalised to the canonical `rgba(r,g,b,a)` form (r/g/b ints
     * 0-255, a float 0-1) before it crosses to native, so this side reads only that
     * form. Returns an Android ARGB Int, or null if absent or not the canonical form.
     */
    fun color(key: String): Int? {
        val raw = str(key) ?: return null
        return parseRgba(raw)
    }

    val flexDirection: String get() = str("flexDirection") ?: "column"
    val isAbsolute: Boolean get() = str("position") == "absolute"

    companion object {
        fun of(props: JsonObject): Style = Style(props["style"] as? JsonObject)

        // Matches the canonical "rgba(r,g,b,a)" color form.
        private val RGBA = Regex(
            """^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)$"""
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
