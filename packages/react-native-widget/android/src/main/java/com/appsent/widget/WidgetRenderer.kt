package com.appsent.widget

import android.content.Context
import android.widget.RemoteViews
import com.appsent.widget.model.Frame
import com.appsent.widget.model.WidgetNode

/**
 * Translates a serialized widget tree into a [RemoteViews] hierarchy, the only
 * thing the launcher can render.
 *
 * Layout is driven by the Yoga pass (with native `StaticLayout` measurement via
 * `YGNodeSetMeasureFunc`): every node carries a computed [Frame] (dp, relative
 * to its parent). Both containers AND `Text` nodes have their Yoga width/height
 * stamped onto RemoteViews so wrapping, `textAlign`, `numberOfLines`, and
 * ellipsis match layout accurately. (`Timer` stays wrap_content so self-ticking
 * digits never clip.)
 *
 * Button PendingIntents target the non-exported [WidgetActionReceiver] so
 * third-party apps cannot forge `com.appsent.widget.ACTION` broadcasts.
 */
@androidx.annotation.RequiresApi(31)
class WidgetRenderer(
    private val context: Context,
    private val bitmapBudgetBytes: Int = DEFAULT_BITMAP_BUDGET_BYTES,
) {
    fun render(nodes: List<WidgetNode>, action: ActionContext? = null): RemoteViews {
        return WidgetRenderContext(context, action, nodes, bitmapBudgetBytes).renderRoot()
    }

    internal companion object {
        /** Keep total decoded bitmaps per RemoteViews safely below Android's
         *  1 MB Binder transaction limit (leaving room for views + Parcel overhead). */
        const val DEFAULT_BITMAP_BUDGET_BYTES = 512 * 1024
        /** Floor per responsive variant when dividing budget across `SizeF` entries. */
        const val MIN_VARIANT_BITMAP_BUDGET_BYTES = 128 * 1024
    }
}
