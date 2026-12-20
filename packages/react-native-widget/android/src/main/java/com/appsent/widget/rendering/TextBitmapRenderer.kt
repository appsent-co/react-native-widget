package com.appsent.widget

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.drawable.Icon
import android.text.SpannableString
import android.text.Spanned
import android.text.TextPaint
import android.text.style.LineHeightSpan
import android.util.TypedValue
import android.widget.RemoteViews
import com.appsent.widget.model.Frame
import java.io.ByteArrayOutputStream
import kotlin.math.ceil
import kotlinx.serialization.json.JsonArray

@androidx.annotation.RequiresApi(31)
internal class TextBitmapRenderer(
    private val context: Context,
    private val widget: String,
    private val budget: BitmapBudget,
) {
    private val pkg = context.packageName

    fun drawRuns(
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
        val layout = TextLayoutManager.layout(text, paint, width, lines, mode, alignmentFor(style.textAlign()))
        val pixels = width.toFloat() * height
        val views = RemoteViews(pkg, R.layout.rnw_text_runs)
        views.setContentDescription(R.id.rnw_text, content)

        // Keep large runs at the measured resolution when a shared buffer
        // fits. Small labels are cheaper inline than a file descriptor each.
        if (budget.usesSharedBuffer(tag)) {
            val full = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
            layout.draw(Canvas(full))
            val shared = full.asShared()
            if (shared !== full) full.recycle()
            views.setImageViewBitmap(R.id.rnw_text, shared)
            return views
        }

        // Text on a transparent background compresses well. Send full-density PNG
        // data when possible, reserving space for later labels in this variant.
        val share = budget.reserveShare(pixels)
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
                    budget.charge(data.size)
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
        budget.charge(bitmap.allocationByteCount)
        val canvas = Canvas(bitmap)
        canvas.scale(bitmap.width.toFloat() / width, bitmap.height.toFloat() / height)
        layout.draw(canvas)
        views.setImageViewBitmap(R.id.rnw_text, bitmap)
        return views
    }

}
