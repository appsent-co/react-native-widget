package com.appsent.widget

import android.content.Context
import android.graphics.Typeface
import android.os.Build
import android.text.Layout
import android.text.SpannableString
import android.text.Spanned
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextUtils
import android.text.style.LineHeightSpan
import android.util.DisplayMetrics
import android.util.TypedValue
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

/**
 * Native text measurer backing Yoga's `YGNodeSetMeasureFunc` on Android via
 * [StaticLayout]. Up-called synchronously from C++ (`HermesWidgetHost.cpp`) on
 * the owner thread during `YGNodeCalculateLayout`.
 *
 * Uses the exact same explicit `sans-serif` family mapping (matching
 * `android:fontFamily="sans-serif"` on `rnw_text*.xml` so OEM launchers like
 * Pixel Launcher cannot substitute a wider theme font), Android's
 * `TypedValue.applyDimension(COMPLEX_UNIT_SP, ...)` (matching Android 14+
 * non-linear `FontScaleConverter`), `lineHeight`, and `numberOfLines`
 * truncation that [WidgetRenderer] applies to RemoteViews `TextView`.
 */
object RnwTextMeasurer {

    // Mirrors rnwcore::MeasureMode in PlatformHost.h
    private const val MODE_UNDEFINED = 0
    private const val MODE_EXACTLY = 1
    private const val MODE_AT_MOST = 2

    @Volatile
    private var displayMetrics: DisplayMetrics? = null

    @Volatile
    private var deviceFontScale: Float = 1f

    @Volatile
    private var density: Float = 1f

    /** Seed display metrics from the host context so StaticLayout measures in
     *  the device's true pixel grid (including Android 14+ non-linear SP
     *  scaling and foldable cover/inner display density switches). */
    fun init(context: Context) {
        val res = context.resources
        val dm = DisplayMetrics().apply { setTo(res.displayMetrics) }
        displayMetrics = dm
        if (dm.density.isFinite() && dm.density > 0f) {
            density = dm.density
        }
        val fs = res.configuration.fontScale
        if (fs.isFinite() && fs > 0f) {
            deviceFontScale = fs
        }
    }

    /**
     * Measure [text] under Yoga's constraints and return `[widthDp, heightDp]`.
     * Called by JNI from `HermesWidgetHost.cpp` (`AndroidTextMeasurer::measure`).
     */
    @JvmStatic
    fun measure(
        text: String,
        fontSize: Float,
        fontWeight: String?,
        lineHeight: Float,
        numberOfLines: Int,
        fontScale: Float,
        widthDp: Float,
        widthMode: Int,
        heightDp: Float,
        heightMode: Int,
    ): FloatArray {
        val dm = displayMetrics
        val d = (dm?.density ?: density).takeIf { it.isFinite() && it > 0f } ?: 1f
        val scale = if (fontScale.isFinite() && fontScale > 0f) fontScale else deviceFontScale
        val baseSize = if (fontSize.isFinite() && fontSize > 0f) fontSize else 14f

        val textSizePx = spToPx(baseSize, scale, d, dm)
        val paint = TextPaint(TextPaint.ANTI_ALIAS_FLAG).apply {
            textSize = textSizePx
            typeface = typefaceForWeight(fontWeight)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
                isElegantTextHeight = true
            }
        }

        val scaledLineHeightPx = if (lineHeight.isFinite() && lineHeight > 0f) {
            ceil(spToPx(lineHeight, scale, d, dm).toDouble()).toInt()
        } else {
            0
        }

        if (text.isEmpty()) {
            val fm = paint.fontMetrics
            val linePx = if (scaledLineHeightPx > 0) {
                scaledLineHeightPx.toFloat()
            } else {
                ceil((fm.descent - fm.ascent).toDouble()).toFloat()
            }
            return floatArrayOf(
                clampAxis(0f, widthDp, widthMode),
                clampAxis(linePx / d, heightDp, heightMode),
            )
        }

        val source: CharSequence = if (scaledLineHeightPx > 0) {
            SpannableString(text).apply {
                setSpan(
                    LineHeightSpan.Standard(scaledLineHeightPx),
                    0,
                    length,
                    Spanned.SPAN_INCLUSIVE_EXCLUSIVE,
                )
            }
        } else {
            text
        }

        // Compute the layout width (px) passed to StaticLayout.
        val desiredPx = ceil(Layout.getDesiredWidth(source, paint).toDouble()).toInt().coerceAtLeast(0)
        val availWidthPx: Int = when (widthMode) {
            MODE_EXACTLY -> if (widthDp.isFinite() && widthDp >= 0f) ceil(widthDp * d).toInt() else desiredPx
            MODE_AT_MOST -> {
                val cap = if (widthDp.isFinite() && widthDp >= 0f) ceil(widthDp * d).toInt() else desiredPx
                min(desiredPx, cap).coerceAtLeast(0)
            }
            else -> desiredPx // MODE_UNDEFINED
        }

        val builder = StaticLayout.Builder.obtain(source, 0, source.length, paint, availWidthPx)
            .setAlignment(Layout.Alignment.ALIGN_NORMAL)
            .setIncludePad(true)
            .setUseLineSpacingFromFallbacks(true)
        if (numberOfLines > 0) {
            builder.setMaxLines(numberOfLines)
            builder.setEllipsize(TextUtils.TruncateAt.END)
        }
        val layout = builder.build()

        var maxLineWidthPx = 0f
        for (i in 0 until layout.lineCount) {
            maxLineWidthPx = max(maxLineWidthPx, layout.getLineWidth(i))
        }

        // Add 1dp horizontal rounding headroom when not pinned to an exact width
        // so dp -> px truncation in RemoteViews.setViewLayoutWidth can never
        // shave 1px off an intrinsic width and spuriously wrap the last word.
        val widthHeadroomDp = if (maxLineWidthPx > 0f && widthMode != MODE_EXACTLY) 1f else 0f
        val measuredWidthDp = ceil((maxLineWidthPx / d).toDouble()).toFloat() + widthHeadroomDp
        val measuredHeightDp = ceil((layout.height.toFloat() / d).toDouble()).toFloat()

        return floatArrayOf(
            clampAxis(measuredWidthDp, widthDp, widthMode),
            clampAxis(measuredHeightDp, heightDp, heightMode),
        )
    }

    /** Convert SP to pixels using Android's [TypedValue.applyDimension] (which
     *  honors Android 14+ non-linear `FontScaleConverter`) when measuring at
     *  the device's live fontScale, falling back to explicit linear scaling
     *  when a custom `fontScale` override is supplied (e.g. tests). */
    private fun spToPx(sp: Float, scale: Float, d: Float, dm: DisplayMetrics?): Float {
        if (dm != null && abs(scale - deviceFontScale) < 0.001f) {
            return TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, sp, dm)
        }
        return sp * scale * d
    }

    private fun clampAxis(measured: Float, constraint: Float, mode: Int): Float = when (mode) {
        MODE_EXACTLY -> if (constraint.isFinite() && constraint >= 0f) constraint else measured
        MODE_AT_MOST -> if (constraint.isFinite() && constraint >= 0f) min(measured, constraint) else measured
        else -> measured
    }

    /** Map RN fontWeight ("100".."900", "bold", "semibold", etc.) to the exact
     *  same explicit `sans-serif*` Roboto family that `rnw_text*.xml` +
     *  [WidgetRenderer.weightSpanFor] render, immune to OEM launcher theme
     *  font overrides (e.g. Pixel Launcher's Google Sans). */
    private fun typefaceForWeight(raw: String?): Typeface = when (raw?.trim()?.lowercase()) {
        null, "", "normal", "regular", "400" -> Typeface.create("sans-serif", Typeface.NORMAL)
        "100", "ultralight", "200", "thin" -> Typeface.create("sans-serif-thin", Typeface.NORMAL)
        "300", "light" -> Typeface.create("sans-serif-light", Typeface.NORMAL)
        "500", "medium" -> Typeface.create("sans-serif-medium", Typeface.NORMAL)
        "600", "semibold", "700", "bold" -> Typeface.create("sans-serif", Typeface.BOLD)
        "800", "heavy", "900", "black" -> Typeface.create("sans-serif-black", Typeface.NORMAL)
        else -> {
            val n = raw.trim().toIntOrNull()
            when {
                n == null -> Typeface.create("sans-serif", Typeface.NORMAL)
                n >= 800 -> Typeface.create("sans-serif-black", Typeface.NORMAL)
                n >= 600 -> Typeface.create("sans-serif", Typeface.BOLD)
                n >= 500 -> Typeface.create("sans-serif-medium", Typeface.NORMAL)
                n <= 200 -> Typeface.create("sans-serif-thin", Typeface.NORMAL)
                n <= 300 -> Typeface.create("sans-serif-light", Typeface.NORMAL)
                else -> Typeface.create("sans-serif", Typeface.NORMAL)
            }
        }
    }
}
