package com.appsent.widget

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProviderInfo
import android.content.ComponentName
import android.content.Context
import android.os.Build
import android.util.Log
import android.widget.RemoteViews

/**
 * Pushes a REAL default-props preview into the launcher's widget picker for every
 * registered RNWidget provider, via AppWidgetManager.setWidgetPreview (Android 15
 * / API 35+). Below 35 this is a hard no-op — the picker falls back to each
 * provider's `previewLayout` (and `previewImage`, if a snapshot was committed)
 * from rnw_widget_info.xml.
 *
 * Reuses the live render pipeline: each provider knows its own widgetName /
 * rootProps / data-driven flag, so we instantiate it and call
 * [BaseWidgetProvider.renderPreviewRemoteViews] — the SAME host + WidgetRenderer
 * path as a placed widget, just at a representative cell size and with no click
 * intents.
 *
 * Boots Hermes per provider, so call OFF the main thread (the
 * ReactWidgetCenterModule background executor). setWidgetPreview is OS
 * rate-limited (~2 calls/hour/provider), so this is app-driven (called once after
 * init), never per-render.
 */
object WidgetPreviewPublisher {

    private const val TAG = "rnwidget"

    /** Representative preview cell size (dp) — a medium home-screen widget,
     *  matching BaseWidgetProvider's DEFAULT_WIDTH/HEIGHT fallback. */
    private const val PREVIEW_WIDTH_DP = 250
    private const val PREVIEW_HEIGHT_DP = 160

    /**
     * Publish a home-screen preview for every RNWidget provider in this package.
     * No-op below API 35. Each provider's failure is isolated so one bad widget
     * can't block the others.
     */
    fun publishAll(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            Log.i(TAG, "setWidgetPreview unavailable below API 35; relying on previewLayout/previewImage")
            return
        }
        val appContext = context.applicationContext
        val manager = AppWidgetManager.getInstance(appContext)
        val providers: List<AppWidgetProviderInfo> =
            manager.getInstalledProvidersForPackage(appContext.packageName, null)

        if (providers.isEmpty()) {
            Log.i(TAG, "WidgetPreviewPublisher: no installed providers in package")
            return
        }

        for (info in providers) {
            try {
                publishOne(appContext, manager, info.provider)
            } catch (t: Throwable) {
                Log.e(TAG, "WidgetPreviewPublisher: failed for ${info.provider}", t)
            }
        }
    }

    @androidx.annotation.RequiresApi(35)
    private fun publishOne(
        appContext: Context,
        manager: AppWidgetManager,
        component: ComponentName,
    ) {
        val provider = instantiateProvider(component) ?: run {
            Log.i(TAG, "WidgetPreviewPublisher: ${component.className} is not a BaseWidgetProvider; skipping")
            return
        }
        val host = provider.hostFor(appContext)
        val preview: RemoteViews = provider.renderPreviewRemoteViews(
            appContext, host, PREVIEW_WIDTH_DP, PREVIEW_HEIGHT_DP,
        )
        val ok = manager.setWidgetPreview(
            component,
            AppWidgetProviderInfo.WIDGET_CATEGORY_HOME_SCREEN,
            preview,
        )
        Log.i(TAG, "WidgetPreviewPublisher.setWidgetPreview($component) -> $ok")
    }

    /** Reflectively construct the provider (its own no-arg ctor) so we can call
     *  its widget-specific render. Returns null if the class isn't one of ours. */
    private fun instantiateProvider(component: ComponentName): BaseWidgetProvider? = try {
        val clazz = Class.forName(component.className)
        if (BaseWidgetProvider::class.java.isAssignableFrom(clazz)) {
            clazz.getDeclaredConstructor().newInstance() as BaseWidgetProvider
        } else null
    } catch (t: Throwable) {
        Log.e(TAG, "WidgetPreviewPublisher: cannot instantiate ${component.className}", t)
        null
    }
}
