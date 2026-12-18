package com.appsent.widget

import android.graphics.Typeface
import android.text.style.CharacterStyle
import android.text.style.StyleSpan
import android.text.style.TypefaceSpan

internal const val DEFAULT_FONT_SIZE_SP = 14f

/** StaticLayout and the launcher's TextView must render the same typeface. */
internal enum class WidgetFont(private val family: String = "sans-serif") {
    REGULAR,
    THIN("sans-serif-thin"),
    LIGHT("sans-serif-light"),
    MEDIUM("sans-serif-medium"),
    BOLD,
    BLACK("sans-serif-black");

    fun typeface(): Typeface =
        Typeface.create(family, if (this == BOLD) Typeface.BOLD else Typeface.NORMAL)

    // Only parcelable spans survive the trip to the launcher.
    fun span(): CharacterStyle? = when (this) {
        REGULAR -> null
        BOLD -> StyleSpan(Typeface.BOLD)
        else -> TypefaceSpan(family)
    }

    companion object {
        fun forWeight(raw: String?): WidgetFont = when (val weight = raw?.trim()?.lowercase()) {
            "ultralight", "thin" -> THIN
            "light" -> LIGHT
            "medium" -> MEDIUM
            "semibold", "bold" -> BOLD
            "heavy", "black" -> BLACK
            else -> when (weight?.toIntOrNull() ?: 400) {
                in Int.MIN_VALUE..200 -> THIN
                in 201..300 -> LIGHT
                in 301..499 -> REGULAR
                in 500..599 -> MEDIUM
                in 600..799 -> BOLD
                else -> BLACK
            }
        }
    }
}
