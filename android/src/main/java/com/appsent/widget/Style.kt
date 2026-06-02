package com.appsent.widget

import android.graphics.Color
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.floatOrNull

/**
 * Thin reader over the `style` object inside a node's props. Mirrors the RN
 * style subset we care about for Phase 1. Values are RN units (dp for sizes,
 * sp for font size) — the renderer passes them to RemoteViews with the matching
 * TypedValue.COMPLEX_UNIT_*.
 */
class Style(private val style: JsonObject?) {

    fun num(key: String): Float? =
        (style?.get(key) as? JsonPrimitive)?.floatOrNull

    fun str(key: String): String? {
        val prim = style?.get(key) as? JsonPrimitive ?: return null
        if (prim.isString) return prim.content
        return null
    }

    fun color(key: String): Int? {
        val raw = str(key) ?: return null
        return try {
            Color.parseColor(raw)
        } catch (_: IllegalArgumentException) {
            null
        }
    }

    val flexDirection: String get() = str("flexDirection") ?: "column"
    val isAbsolute: Boolean get() = str("position") == "absolute"

    companion object {
        fun of(props: JsonObject): Style = Style(props["style"] as? JsonObject)
    }
}
