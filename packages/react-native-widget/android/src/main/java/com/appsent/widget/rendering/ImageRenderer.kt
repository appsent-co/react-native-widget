package com.appsent.widget

import android.util.TypedValue
import android.widget.RemoteViews
import com.appsent.widget.model.ElementNode
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

@androidx.annotation.RequiresApi(31)
internal fun WidgetRenderContext.buildImage(node: ElementNode): RemoteViews {
    val resizeMode = (node.props["resizeMode"] as? JsonPrimitive)?.contentOrNull
    val rv = RemoteViews(pkg, imageLayoutFor(resizeMode))

    Style.of(node.props).borderRadius()?.let { radius ->
        rv.setViewOutlinePreferredRadius(
            R.id.rnw_image,
            radius,
            TypedValue.COMPLEX_UNIT_DIP,
        )
    }

    images.decode(node)?.let { rv.setImageViewBitmap(R.id.rnw_image, it) }
    return rv
}

private fun imageLayoutFor(resizeMode: String?): Int = when (resizeMode) {
    "contain" -> R.layout.rnw_image_contain
    "stretch" -> R.layout.rnw_image_stretch
    "center" -> R.layout.rnw_image_center
    else -> R.layout.rnw_image
}
