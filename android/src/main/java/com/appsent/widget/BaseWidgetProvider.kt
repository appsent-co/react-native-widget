package com.appsent.widget

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.res.Configuration
import android.os.Bundle
import android.util.Log
import android.widget.RemoteViews
import com.appsent.widget.model.WidgetTree
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap

/**
 * Base AppWidgetProvider driving the widget pipeline:
 *
 *  - **Single-boot `(tree, policy)`**: every render reads both the serialized
 *    tree and the declarative `RefreshPolicy` in ONE Hermes boot.
 *  - **Off-`goAsync()` data loads**: data-driven widgets (`isDataDriven() == true`)
 *    enqueue an immediate [RefreshWorker] (with `NetworkType.CONNECTED`) instead
 *    of blocking `goAsync()`'s ~10s ANR window on a 20s network loader.
 *  - **Serialized execution**: static updates run on [WidgetExecutors.renderExecutor]
 *    rather than unbounded `Thread.start()`.
 *  - **Non-exported actions**: widget action taps are handled by the non-exported
 *    [WidgetActionReceiver], never on this exported AppWidgetProvider.
 *  - **Production LKG fallback + error hook**: successful renders persist a
 *    last-known-good snapshot; failures invoke [onRenderError] +
 *    [WidgetErrorHandler.onRenderError] and substitute the LKG snapshot in
 *    release builds instead of showing a red developer error card.
 *  - **Dark Mode + fontScale**: passes `colorScheme` (`"light"`/`"dark"`) and
 *    `configuration.fontScale` into both JS render context and native layout.
 */
abstract class BaseWidgetProvider : AppWidgetProvider() {

    /** Where the serialized tree comes from. */
    protected abstract fun createHost(context: Context): WidgetHost

    /** Props passed to the render entry. */
    protected open fun rootProps(context: Context): String = WidgetHost.EMPTY_PROPS

    /** Data-driven widgets (those with a `defineLoader`) run loadAndRender in
     *  [RefreshWorker] instead of a synchronous static render. Default: static. */
    protected open fun isDataDriven(): Boolean = false

    /** The registered widget name, threaded into the loader ctx (`ctx.widget`).
     *  Null = the default widget. */
    protected open fun widgetName(): String? = null

    /** Override to observe render errors for this provider (telemetry/Sentry). */
    protected open fun onRenderError(context: Context, appWidgetId: Int, error: String) {}

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray,
    ) {
        val appContext = context.applicationContext
        val provider = ComponentName(appContext, javaClass)

        if (appWidgetIds.isEmpty()) return

        if (isDataDriven()) {
            // Move network loadAndRender (20s deadline) off goAsync() (~10s ANR
            // wall) into WorkManager with NetworkType.CONNECTED constraint.
            appWidgetIds.forEach { id ->
                RefreshScheduler.enqueueImmediate(
                    context = appContext,
                    provider = provider,
                    appWidgetId = id,
                    requiresNetwork = true,
                )
            }
            // While RefreshWorker is queued (or deferred offline due to
            // NetworkType.CONNECTED), avoid leaving the widget stuck on
            // rnw_widget_loading: reuse any cached LKG snapshot without booting
            // Hermes, or on first placement (no LKG yet) render the widget's
            // fast static placeholder without saving it as LKG.
            runOnRenderExecutor(context) { ctx ->
                val storage = WidgetStorage(ctx)
                var host: WidgetHost? = null
                appWidgetIds.forEach { id ->
                    val lkgKey = lkgKeyFor(id)
                    val existingLkg = storage.loadLKG(lkgKey)
                    val lkgNodes = existingLkg?.let {
                        runCatching { WidgetTree.parse(it) }.getOrNull()
                    }.orEmpty()
                    if (lkgNodes.isNotEmpty()) {
                        // Re-apply cached LKG (e.g. after reboot offline) unless
                        // RefreshWorker already persisted a newer snapshot.
                        val action = ActionContext(id, provider)
                        val remoteViews = WidgetRenderer(ctx).render(lkgNodes, action)
                        synchronized(updateLockFor(id)) {
                            if (storage.loadLKG(lkgKey) == existingLkg) {
                                appWidgetManager.updateAppWidget(id, remoteViews)
                            }
                        }
                    } else {
                        val h = host ?: createHost(ctx).also { host = it }
                        renderToWidgetAndReadPolicy(
                            appContext = ctx,
                            manager = appWidgetManager,
                            host = h,
                            id = id,
                            staticOnly = true,
                            saveLKG = false,
                        )
                    }
                }
            }
            return
        }

        // Fast static render on the serialized render executor (single Hermes
        // boot per widget id returning both tree and RefreshPolicy).
        runOnRenderExecutor(context) { ctx ->
            val host = createHost(ctx)
            appWidgetIds.forEach { id ->
                val policy = renderToWidgetAndReadPolicy(ctx, appWidgetManager, host, id, staticOnly = true)
                RefreshScheduler.schedule(ctx, provider, id, policy, requiresNetwork = false)
            }
        }
    }

    override fun onAppWidgetOptionsChanged(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        newOptions: Bundle,
    ) {
        val appContext = context.applicationContext
        val provider = ComponentName(appContext, javaClass)

        if (isDataDriven()) {
            // Re-run loadAndRender at the new cell size inside RefreshWorker.
            RefreshScheduler.enqueueImmediate(
                context = appContext,
                provider = provider,
                appWidgetId = appWidgetId,
                requiresNetwork = true,
            )
            return
        }

        runOnRenderExecutor(context) { ctx ->
            renderToWidgetAndReadPolicy(ctx, appWidgetManager, createHost(ctx), appWidgetId, staticOnly = true)
        }
    }

    /** Cancel any scheduled refresh work and clean up LKG caches on removal. */
    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        val provider = ComponentName(context, javaClass)
        val storage = WidgetStorage(context)
        appWidgetIds.forEach { id ->
            RefreshScheduler.cancel(context, provider, id)
            synchronized(updateLockFor(id)) {
                storage.clearLKG(lkgKeyFor(id))
            }
            updateLocks.remove(id)
        }
        super.onDeleted(context, appWidgetIds)
    }

    /**
     * Entry point called directly by [RefreshWorker.doWork] on WorkManager's
     * background thread (no BroadcastReceiver / `goAsync()` time cap). Performs
     * a SINGLE Hermes boot returning both the rendered tree and `RefreshPolicy`.
     */
    internal fun performUpdateInWorker(
        appContext: Context,
        appWidgetId: Int,
        fromPeriodicTick: Boolean,
    ) {
        val manager = AppWidgetManager.getInstance(appContext)
        val provider = ComponentName(appContext, javaClass)
        val host = createHost(appContext)
        val policy = renderToWidgetAndReadPolicy(
            appContext = appContext,
            manager = manager,
            host = host,
            id = appWidgetId,
            staticOnly = false,
        )
        RefreshScheduler.schedule(
            context = appContext,
            provider = provider,
            appWidgetId = appWidgetId,
            policy = policy,
            requiresNetwork = isDataDriven(),
            fromPeriodicTick = fromPeriodicTick,
        )
    }

    /**
     * Entry point called by the non-exported [WidgetActionReceiver] after an
     * action mutates storage. Static widgets re-render immediately on the
     * action executor; data-driven widgets enqueue an immediate [RefreshWorker]
     * so network loaders stay off `goAsync()`.
     */
    internal fun rerenderAfterAction(
        appContext: Context,
        appWidgetId: Int,
        host: WidgetHost,
    ) {
        val manager = AppWidgetManager.getInstance(appContext)
        if (isDataDriven()) {
            RefreshScheduler.enqueueImmediate(
                context = appContext,
                provider = ComponentName(appContext, javaClass),
                appWidgetId = appWidgetId,
                requiresNetwork = true,
            )
        } else {
            renderToWidgetAndReadPolicy(appContext, manager, host, appWidgetId, staticOnly = true)
        }
    }

    /**
     * Render a static picker preview (API 35+ `setWidgetPreview`). Never blocks
     * on the network and omits click PendingIntents.
     */
    internal fun renderPreviewRemoteViews(
        appContext: Context,
        host: WidgetHost,
        widthDp: Int,
        heightDp: Int,
    ): RemoteViews {
        val result = executeRender(appContext, host, widthDp, heightDp, staticOnly = true)
        return WidgetRenderer(appContext).render(WidgetTree.parse(result.treeJson), action = null)
    }

    /** Same-package bridge for [WidgetPreviewPublisher] and [WidgetActionReceiver]. */
    internal fun hostFor(context: Context): WidgetHost = createHost(context)

    // --- internals -----------------------------------------------------------

    private fun renderToWidgetAndReadPolicy(
        appContext: Context,
        manager: AppWidgetManager,
        host: WidgetHost,
        id: Int,
        staticOnly: Boolean,
        saveLKG: Boolean = true,
    ): RefreshScheduler.RefreshPolicy {
        val (w, h) = cellSizeDp(manager, id)
        val result = executeRender(appContext, host, w, h, staticOnly = staticOnly)
        val storage = WidgetStorage(appContext)
        val lkgKey = lkgKeyFor(id)
        val debuggable = ReactWidgetCenterEngine.isDebuggable(appContext)
        val action = ActionContext(id, ComponentName(appContext, javaClass))

        val nodesToRender = if (result.ok) {
            runCatching { WidgetTree.parse(result.treeJson) }.getOrElse { emptyList() }
        } else {
            val err = result.error ?: "widget render failed"
            if (debuggable) {
                Log.e(TAG, "render failed (widget=${widgetName() ?: "default"} id=$id): $err")
            } else {
                Log.e(TAG, "render failed (widget=${widgetName() ?: "default"} id=$id)")
            }
            runCatching { onRenderError(appContext, id, err) }
            runCatching { WidgetErrorHandler.onRenderError?.invoke(appContext, widgetName(), err) }

            if (debuggable) {
                // Debug builds: show the red developer error card.
                runCatching { WidgetTree.parse(result.treeJson) }.getOrElse { emptyList() }
            } else {
                // Release builds: fall back to last-known-good snapshot rather
                // than displaying a red developer error card on the home screen.
                // If no LKG exists yet, skip overwriting the widget (empty).
                storage.loadLKG(lkgKey)?.let {
                    runCatching { WidgetTree.parse(it) }.getOrNull()
                } ?: emptyList()
            }
        }

        if (nodesToRender.isNotEmpty()) {
            val remoteViews = WidgetRenderer(appContext).render(nodesToRender, action)
            synchronized(updateLockFor(id)) {
                if (result.ok && saveLKG) {
                    storage.saveLKG(lkgKey, result.treeJson)
                    manager.updateAppWidget(id, remoteViews)
                } else if (saveLKG || storage.loadLKG(lkgKey) == null) {
                    // For non-LKG placeholder renders (e.g. data-driven first
                    // placement), never overwrite a fresher LKG already written
                    // by RefreshWorker.
                    manager.updateAppWidget(id, remoteViews)
                }
            }
        }

        return RefreshScheduler.decode(result.policyJson)
    }

    /**
     * Single-boot render (+ policy read), threading `colorScheme` and `fontScale`
     * into both JS render context and native layout, and building the loader
     * `ctx` with proper [JSONObject] serialization (never raw string concat).
     */
    private fun executeRender(
        appContext: Context,
        host: WidgetHost,
        w: Int,
        h: Int,
        staticOnly: Boolean,
    ): RenderResult {
        val storage = WidgetStorage(appContext).load()
        val colorScheme = currentColorScheme(appContext)
        val fontScale = currentFontScale(appContext)
        return if (isDataDriven() && !staticOnly) {
            val ctx = buildLoaderContextJson(
                storageJson = storage,
                widthDp = w,
                heightDp = h,
                widgetName = widgetName(),
                colorScheme = colorScheme,
                fontScale = fontScale,
            )
            host.loadAndRenderWithPolicy(
                props = rootProps(appContext),
                widthDp = w,
                heightDp = h,
                storageJson = storage,
                ctxJson = ctx,
                colorScheme = colorScheme,
                fontScale = fontScale,
            )
        } else {
            host.renderWithPolicy(
                props = rootProps(appContext),
                widthDp = w,
                heightDp = h,
                storageJson = storage,
                colorScheme = colorScheme,
                fontScale = fontScale,
            )
        }
    }

    private fun lkgKeyFor(appWidgetId: Int): String =
        "${widgetName() ?: javaClass.simpleName}_$appWidgetId"

    /** Submit [block] to the serialized render executor, holding `goAsync()`. */
    private fun runOnRenderExecutor(context: Context, block: (Context) -> Unit) {
        val pending = goAsync()
        val appContext = context.applicationContext
        WidgetExecutors.renderExecutor.execute {
            try {
                block(appContext)
            } catch (t: Throwable) {
                Log.e(TAG, "widget render work failed", t)
            } finally {
                pending?.finish()
            }
        }
    }

    private fun cellSizeDp(manager: AppWidgetManager, id: Int): Pair<Int, Int> {
        val opts = manager.getAppWidgetOptions(id)
        val w = opts.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0)
        val h = opts.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0)
        return Pair(if (w > 0) w else DEFAULT_WIDTH_DP, if (h > 0) h else DEFAULT_HEIGHT_DP)
    }

    internal companion object {
        private const val TAG = "rnwidget"
        private const val DEFAULT_WIDTH_DP = 250
        private const val DEFAULT_HEIGHT_DP = 160
        private val updateLocks = ConcurrentHashMap<Int, Any>()

        private fun updateLockFor(appWidgetId: Int): Any =
            updateLocks.computeIfAbsent(appWidgetId) { Any() }

        fun currentColorScheme(context: Context): String {
            val nightMode = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
            return if (nightMode == Configuration.UI_MODE_NIGHT_YES) "dark" else "light"
        }

        fun currentFontScale(context: Context): Float {
            val scale = context.resources.configuration.fontScale
            return if (scale.isFinite() && scale > 0f) scale else 1f
        }

        /** Properly JSON-serialized loader context (never raw string concatenation). */
        fun buildLoaderContextJson(
            storageJson: String,
            widthDp: Int,
            heightDp: Int,
            widgetName: String?,
            colorScheme: String,
            fontScale: Float,
        ): String {
            val storageObj = runCatching { JSONObject(storageJson) }.getOrElse { JSONObject() }
            return JSONObject().apply {
                put("storage", storageObj)
                put("width", widthDp)
                put("height", heightDp)
                if (!widgetName.isNullOrEmpty()) {
                    put("widget", widgetName)
                }
                put("colorScheme", colorScheme)
                put("fontScale", fontScale.toDouble())
            }.toString()
        }
    }
}
