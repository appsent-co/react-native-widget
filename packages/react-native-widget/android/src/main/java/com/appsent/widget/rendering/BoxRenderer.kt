package com.appsent.widget

import android.util.TypedValue
import android.widget.RemoteViews
import com.appsent.widget.model.ElementNode

@androidx.annotation.RequiresApi(31)
internal fun WidgetRenderContext.buildBox(node: ElementNode): RemoteViews {
    val rv = RemoteViews(pkg, R.layout.rnw_box)
    val style = Style.of(node.props)
    style.color("backgroundColor")?.let {
        rv.setInt(R.id.rnw_container, "setBackgroundColor", it)
    }
    style.borderRadius()?.let { radius ->
        rv.setViewOutlinePreferredRadius(
            R.id.rnw_container,
            radius,
            TypedValue.COMPLEX_UNIT_DIP,
        )
    }
    node.children.forEach { child ->
        val childRv = framedNode(child)
        rv.addView(R.id.rnw_container, childRv)
    }
    if (action != null) interactions.wireInteraction(rv, node, action)
    return rv
}
