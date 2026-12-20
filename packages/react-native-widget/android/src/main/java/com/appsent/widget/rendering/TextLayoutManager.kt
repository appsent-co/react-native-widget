package com.appsent.widget

import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextUtils

/** Keep measurement and bitmap painting on identical StaticLayout defaults. */
internal object TextLayoutManager {
    fun layout(
        text: CharSequence,
        paint: TextPaint,
        width: Int,
        lines: Int?,
        mode: String? = null,
        alignment: Layout.Alignment? = null,
    ): StaticLayout {
        val builder = StaticLayout.Builder.obtain(text, 0, text.length, paint, width)
            .setAlignment(alignment ?: Layout.Alignment.ALIGN_NORMAL)
            .setIncludePad(true)
            .setUseLineSpacingFromFallbacks(true)
        if (lines != null && lines > 0) {
            builder.setMaxLines(lines)
            if (mode != "clip") builder.setEllipsize(when {
                lines == 1 && mode == "head" -> TextUtils.TruncateAt.START
                lines == 1 && mode == "middle" -> TextUtils.TruncateAt.MIDDLE
                else -> TextUtils.TruncateAt.END
            })
        }
        return builder.build()
    }
}
