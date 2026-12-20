package com.appsent.widget

import android.content.Context
import com.appsent.widget.model.ElementNode
import com.appsent.widget.model.WidgetNode
import kotlin.math.ceil
import kotlinx.serialization.json.JsonArray

/** One allocation per responsive size and appearance. Reserve shared buffers
 * before dividing the remaining parcel space between text and images. */
@androidx.annotation.RequiresApi(31)
internal class BitmapBudget(
    private val context: Context,
    nodes: List<WidgetNode>,
    images: WidgetImageDecoder,
    bitmapBudgetBytes: Int,
) {
    // RemoteViews parcels shared bitmaps by descriptor. Bound decoded memory
    // separately from inline PNG bytes, across all sizes and appearances.
    private val sharedTextTags = mutableSetOf<Int>()
    private var sharedTextBytes = 0
    private var remainingTextBytes = 0
    private var remainingTextPixels = 0f

    init {
        val dm = context.resources.displayMetrics
        // AppWidgetManager limits decoded bitmaps to 1.5 ARGB screens. Reserve
        // space for inline images, then divide the rest across sizes and themes.
        val fraction = bitmapBudgetBytes.toDouble() / WidgetRenderer.DEFAULT_BITMAP_BUDGET_BYTES
        val decodedLimit = minOf(dm.widthPixels.toLong() * dm.heightPixels * 6, 16L * 1024 * 1024)
        sharedTextBytes = ((decodedLimit - WidgetRenderer.DEFAULT_BITMAP_BUDGET_BYTES).coerceAtLeast(0) * fraction).toInt()
        val pixels = textArea(nodes)
        // Share the parcel budget across all custom text leaves, including small labels.
        val textBudget = minOf(bitmapBudgetBytes - minOf(images.requestedBytes, bitmapBudgetBytes / 3),
            (pixels * 4).toInt())
        remainingTextBytes = textBudget
        remainingTextPixels = pixels
        images.allocate(bitmapBudgetBytes - textBudget)
    }

    private fun textArea(nodes: List<WidgetNode>): Float {
        var area = 0f
        for (node in nodes.filterIsInstance<ElementNode>()) {
            if (node.type != "Text") area += textArea(node.children)
            else if (node.props["textRuns"] is JsonArray) node.layout?.let {
                val d = context.resources.displayMetrics.density
                val width = ceil(it.width * d)
                val height = ceil(it.height * d)
                val pixels = width * height
                if (pixels in 16384f..1000000f && pixels * 4 <= sharedTextBytes &&
                    width <= 4096 && height <= 4096) {
                    sharedTextTags.add(node.tag)
                    sharedTextBytes -= (pixels * 4).toInt()
                } else {
                    area += pixels
                }
            }
        }
        return area
    }

    fun usesSharedBuffer(tag: Int) = tag in sharedTextTags

    fun reserveShare(pixels: Float): Float {
        val share = (pixels / remainingTextPixels.coerceAtLeast(pixels)) * remainingTextBytes
        remainingTextPixels -= pixels
        return share
    }

    fun charge(bytes: Int) {
        remainingTextBytes = (remainingTextBytes - bytes).coerceAtLeast(0)
    }
}
