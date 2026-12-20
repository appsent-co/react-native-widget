package com.appsent.widget

import android.os.SystemClock
import android.util.TypedValue
import android.widget.RemoteViews
import com.appsent.widget.model.ElementNode
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull

@androidx.annotation.RequiresApi(31)
internal fun WidgetRenderContext.buildTimer(node: ElementNode): RemoteViews {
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
