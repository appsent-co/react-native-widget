package com.appsent.widget

import android.appwidget.AppWidgetManager
import android.content.Context
import android.os.Build
import android.os.Bundle
import android.util.SizeF
import android.widget.RemoteViews
import com.appsent.widget.model.WidgetNode
import kotlin.math.roundToInt

private const val DEFAULT_WIDTH_DP = 250
private const val DEFAULT_HEIGHT_DP = 160
private const val MAX_RESPONSIVE_SIZES = 4

/** Keep the original SizeF for the launcher and rounded dp for layout and cache keys. */
internal class RequestedSize(val sizeF: SizeF) {
    val widthDp = sizeF.width.roundToInt().coerceAtLeast(1)
    val heightDp = sizeF.height.roundToInt().coerceAtLeast(1)
    val family = familyForSizeDp(widthDp, heightDp)
}

private fun familyForSizeDp(widthDp: Int, heightDp: Int): String = when {
    widthDp < 180 && heightDp < 180 -> "systemSmall"
    widthDp >= 220 && heightDp >= 220 -> "systemLarge"
    else -> "systemMedium"
}

internal fun requestedSizes(
    manager: AppWidgetManager,
    id: Int,
    optionsOverride: Bundle? = null,
): List<RequestedSize> {
    val options = optionsOverride ?: manager.getAppWidgetOptions(id)
    val sizes: List<SizeF>? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        options.getParcelableArrayList(AppWidgetManager.OPTION_APPWIDGET_SIZES, SizeF::class.java)
    } else {
        @Suppress("DEPRECATION")
        options.getParcelableArrayList(AppWidgetManager.OPTION_APPWIDGET_SIZES)
    }

    val variants = sizes.orEmpty().asSequence()
        .filter { it.width.isFinite() && it.height.isFinite() && it.width > 0f && it.height > 0f }
        .map(::RequestedSize)
        .distinctBy { it.widthDp to it.heightDp }
        .take(MAX_RESPONSIVE_SIZES)
        .toList()
    if (variants.isNotEmpty()) return variants

    val width = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH)
        .takeIf { it > 0 } ?: DEFAULT_WIDTH_DP
    val height = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT)
        .takeIf { it > 0 } ?: DEFAULT_HEIGHT_DP
    return listOf(RequestedSize(SizeF(width.toFloat(), height.toFloat())))
}

/** Fresh and cached trees share a single bitmap budget in the launcher's Binder parcel. */
internal fun buildResponsiveRemoteViews(
    context: Context,
    variants: List<RequestedSize>,
    trees: List<List<WidgetNode>>,
    action: ActionContext,
): RemoteViews? {
    if (trees.isEmpty()) return null
    val budget = (WidgetRenderer.DEFAULT_BITMAP_BUDGET_BYTES / trees.size)
        .coerceAtLeast(WidgetRenderer.MIN_VARIANT_BITMAP_BUDGET_BYTES)
    val sizeMap = LinkedHashMap<SizeF, RemoteViews>()
    trees.forEachIndexed { index, nodes ->
        if (nodes.isNotEmpty()) {
            sizeMap[variants[index].sizeF] = WidgetRenderer(context, budget).render(nodes, action)
        }
    }
    return when (sizeMap.size) {
        0 -> null
        1 -> sizeMap.values.first()
        else -> RemoteViews(sizeMap)
    }
}
