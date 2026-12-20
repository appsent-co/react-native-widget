package com.appsent.widget

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.res.Configuration
import android.os.Bundle
import android.util.Log
import android.util.SizeF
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

    override fun onReceive(context: Context, intent: android.content.Intent) {
        if (android.os.Build.VERSION.SDK_INT < 31) return
        observeAppearance(context.applicationContext, javaClass.name)
        super.onReceive(context, intent)
    }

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

    /** Optional default per-widget configuration JSON (`"{...}"`) declared in
     *  the Expo plugin's `configParams`. Instance-specific config saved via
     *  [WidgetStorage.saveWidgetConfig] overlays these defaults. */
    protected open fun defaultConfig(context: Context): String? = null

    /** Resolved per-instance configuration JSON (`ctx.config`) for [appWidgetId],
     *  merging any saved instance config over [defaultConfig]. Returns null when
     *  unconfigured. */
    protected open fun widgetConfig(context: Context, appWidgetId: Int): String? {
        val config = defaultConfig(context)?.let { runCatching { JSONObject(it) }.getOrNull() } ?: JSONObject()
        val saved = WidgetStorage(context).loadWidgetConfig(appWidgetId)
            ?.let { runCatching { JSONObject(it) }.getOrNull() }
        saved?.keys()?.forEach { key -> config.put(key, saved.get(key)) }
        return config.takeIf { it.length() > 0 }?.toString()
    }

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
                    val variants = requestedSizes(appWidgetManager, id)
                    val configJson = widgetConfig(ctx, id)
                    val keys = SnapshotKeys(lkgKeyFor(id), configJson)
                    val primaryKey = keys.sized(variants.first())
                    val existingPrimary = storage.loadLKG(primaryKey) ?: storage.loadLKG(keys.primary)
                    val action = ActionContext(id, provider)
                    val cachedViews = buildCachedResponsiveViews(ctx, storage, keys, variants, action)
                    if (cachedViews != null && existingPrimary != null) {
                        // Re-apply cached LKG (e.g. after reboot offline) unless
                        // RefreshWorker already persisted a newer snapshot.
                        synchronized(updateLockFor(id)) {
                            val currentPrimary = storage.loadLKG(primaryKey) ?: storage.loadLKG(keys.primary)
                            if (currentPrimary == existingPrimary && widgetConfig(ctx, id) == configJson) {
                                appWidgetManager.updateAppWidget(id, cachedViews)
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
            // Check whether every newly requested OPTION_APPWIDGET_SIZES variant
            // already has a cached LKG snapshot (e.g. rotation / foldable flip):
            // if so, apply it immediately (works offline with zero network fetch).
            // Otherwise enqueue RefreshWorker to fetch + render the new sizes.
            runOnRenderExecutor(context) { ctx ->
                val storage = WidgetStorage(ctx)
                val variants = requestedSizes(appWidgetManager, appWidgetId, newOptions)
                val action = ActionContext(appWidgetId, provider)
                val configJson = widgetConfig(ctx, appWidgetId)
                val keys = SnapshotKeys(lkgKeyFor(appWidgetId), configJson)
                val exactCached = buildExactCachedResponsiveViews(ctx, storage, keys, variants, action)
                if (exactCached != null) {
                    synchronized(updateLockFor(appWidgetId)) {
                        if (widgetConfig(ctx, appWidgetId) == configJson) {
                            appWidgetManager.updateAppWidget(appWidgetId, exactCached)
                        }
                    }
                } else {
                    RefreshScheduler.enqueueImmediate(
                        context = ctx,
                        provider = provider,
                        appWidgetId = appWidgetId,
                        requiresNetwork = true,
                    )
                }
            }
            return
        }

        runOnRenderExecutor(context) { ctx ->
            renderToWidgetAndReadPolicy(
                appContext = ctx,
                manager = appWidgetManager,
                host = createHost(ctx),
                id = appWidgetId,
                staticOnly = true,
                optionsOverride = newOptions,
            )
        }
    }

    /** Cancel any scheduled refresh work and clean up LKG caches + config on removal. */
    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        val provider = ComponentName(context, javaClass)
        val storage = WidgetStorage(context)
        appWidgetIds.forEach { id ->
            RefreshScheduler.cancel(context, provider, id)
            synchronized(updateLockFor(id)) {
                storage.clearLKGPrefix(lkgKeyFor(id))
                storage.clearWidgetConfig(id)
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
    @androidx.annotation.RequiresApi(31)
    internal fun renderPreviewRemoteViews(
        appContext: Context,
        host: WidgetHost,
        widthDp: Int,
        heightDp: Int,
    ): RemoteViews {
        val variant = RequestedSize(SizeF(widthDp.toFloat(), heightDp.toFloat()))
        val result = executeRender(
            appContext = appContext,
            host = host,
            variants = listOf(variant),
            configJson = defaultConfig(appContext),
            staticOnly = true,
        )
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
        optionsOverride: Bundle? = null,
    ): RefreshScheduler.RefreshPolicy {
        if (android.os.Build.VERSION.SDK_INT < 31) return RefreshScheduler.RefreshPolicy.Never
        val variants = requestedSizes(manager, id, optionsOverride)
        val configJson = widgetConfig(appContext, id)
        val result = executeRender(
            appContext = appContext,
            host = host,
            variants = variants,
            configJson = configJson,
            staticOnly = staticOnly,
        )
        val storage = WidgetStorage(appContext)
        val keys = SnapshotKeys(lkgKeyFor(id), configJson)
        val lkgKey = keys.sized(variants.first())
        val debuggable = ReactWidgetCenterEngine.isDebuggable(appContext)
        val action = ActionContext(id, ComponentName(appContext, javaClass))

        if (result.ok) {
            val treesByVariant: List<String> = if (variants.size > 1 && result.sizeTrees.size == variants.size) {
                result.sizeTrees
            } else {
                listOf(result.treeJson)
            }
            val parsedTrees = treesByVariant.mapIndexed { index, tree ->
                val alternate = result.alternateTrees.getOrNull(index)
                val pair = if (result.primaryDark && alternate != null) {
                    AppearanceTrees(alternate, tree)
                } else AppearanceTrees(tree, alternate)
                pair.decode()
            }
            val views = buildResponsiveRemoteViews(appContext, variants, parsedTrees, action)
                ?: return RefreshScheduler.decode(result.policyJson)
            synchronized(updateLockFor(id)) {
                if (widgetConfig(appContext, id) != configJson) return@synchronized
                if (saveLKG) {
                    parsedTrees.forEachIndexed { index, nodes ->
                        if (nodes != null) {
                            val size = variants[index]
                            storage.saveLKG(keys.sized(size), nodes.snapshot)
                        }
                    }
                    parsedTrees.first()?.let { storage.saveLKG(keys.primary, it.snapshot) }
                }
                // A placeholder must never replace a fresher snapshot from RefreshWorker.
                if (saveLKG || (storage.loadLKG(lkgKey) == null && storage.loadLKG(keys.primary) == null)) {
                    manager.updateAppWidget(id, views)
                }
            }
            return RefreshScheduler.decode(result.policyJson)
        }

        // Render failed: log (redacted in release), fire telemetry hooks, and
        // show either the debug error card or size-scoped LKG fallback.
        val err = result.error ?: "widget render failed"
        if (debuggable) {
            Log.e(TAG, "render failed (widget=${widgetName() ?: "default"} id=$id): $err")
        } else {
            Log.e(TAG, "render failed (widget=${widgetName() ?: "default"} id=$id)")
        }
        runCatching { onRenderError(appContext, id, err) }
        runCatching { WidgetErrorHandler.onRenderError?.invoke(appContext, widgetName(), err) }

        val fallbackViews: RemoteViews? = if (debuggable) {
            val errNodes = runCatching { WidgetTree.parse(result.treeJson) }.getOrElse { emptyList() }
            if (errNodes.isNotEmpty()) WidgetRenderer(appContext).render(errNodes, action) else null
        } else {
            buildCachedResponsiveViews(appContext, storage, keys, variants, action)
        }

        if (fallbackViews != null) {
            synchronized(updateLockFor(id)) {
                if (widgetConfig(appContext, id) != configJson) return@synchronized
                if (saveLKG || (storage.loadLKG(lkgKey) == null && storage.loadLKG(keys.primary) == null)) {
                    manager.updateAppWidget(id, fallbackViews)
                }
            }
        }

        return RefreshScheduler.decode(result.policyJson)
    }

    /**
     * Build a cached [RemoteViews] ONLY when EVERY requested size variant has a
     * matching size-scoped LKG snapshot on disk. Returns null if any requested
     * size is missing.
     */
    private fun buildExactCachedResponsiveViews(
        appContext: Context,
        storage: WidgetStorage,
        keys: SnapshotKeys,
        variants: List<RequestedSize>,
        action: ActionContext,
    ): RemoteViews? {
        val trees = variants.map { size ->
            val json = storage.loadLKG(keys.sized(size)) ?: return null
            AppearanceTrees.fromSnapshot(json) ?: return null
        }
        return buildResponsiveRemoteViews(appContext, variants, trees, action)
    }

    private fun buildCachedResponsiveViews(
        appContext: Context,
        storage: WidgetStorage,
        keys: SnapshotKeys,
        variants: List<RequestedSize>,
        action: ActionContext,
    ): RemoteViews? {
        buildExactCachedResponsiveViews(appContext, storage, keys, variants, action)?.let { return it }
        val primary = variants.first()
        val fallbackJson = storage.loadLKG(keys.sized(primary))
            ?: storage.loadLKG(keys.primary)
            ?: return null
        val nodes = AppearanceTrees.fromSnapshot(fallbackJson) ?: return null
        return buildResponsiveRemoteViews(appContext, listOf(primary), listOf(nodes), action)
    }

    /**
     * Single-boot render (+ policy read), threading `colorScheme`, `fontScale`,
     * `family`, `configJson`, and all responsive `OPTION_APPWIDGET_SIZES`
     * variants into ONE Hermes boot (and ONE loader fetch for data-driven
     * widgets).
     */
    private fun executeRender(
        appContext: Context,
        host: WidgetHost,
        variants: List<RequestedSize>,
        configJson: String?,
        staticOnly: Boolean,
    ): RenderResult {
        val storage = WidgetStorage(appContext).load()
        val colorScheme = currentColorScheme(appContext)
        val fontScale = currentFontScale(appContext)
        val primary = variants.first()
        val sizeSpecs = variants.map { WidgetSizeSpec(it.widthDp, it.heightDp, it.family) }
        return if (isDataDriven() && !staticOnly) {
            val ctx = buildLoaderContextJson(
                storageJson = storage,
                widthDp = primary.widthDp,
                heightDp = primary.heightDp,
                widgetName = widgetName(),
                colorScheme = colorScheme,
                fontScale = fontScale,
                family = primary.family,
                configJson = configJson,
            )
            host.loadAndRenderWithPolicy(
                props = rootProps(appContext),
                widthDp = primary.widthDp,
                heightDp = primary.heightDp,
                storageJson = storage,
                ctxJson = ctx,
                colorScheme = colorScheme,
                fontScale = fontScale,
                family = primary.family,
                configJson = configJson,
                sizes = sizeSpecs,
            )
        } else {
            host.renderWithPolicy(
                props = rootProps(appContext),
                widthDp = primary.widthDp,
                heightDp = primary.heightDp,
                storageJson = storage,
                colorScheme = colorScheme,
                fontScale = fontScale,
                family = primary.family,
                configJson = configJson,
                sizes = sizeSpecs,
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

    internal companion object {
        private const val TAG = "rnwidget"
        // Some launchers reapply existing views instead of reinflating layout-night.
        // Request fresh views on an actual uiMode change while the process is alive.
        private val observedProviders = mutableSetOf<String>()

        @Synchronized
        private fun observeAppearance(app: Context, provider: String) {
            if (!observedProviders.add(provider)) return
            app.registerComponentCallbacks(object : android.content.ComponentCallbacks {
                private var night = app.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK

                override fun onConfigurationChanged(newConfig: Configuration) {
                    val next = newConfig.uiMode and Configuration.UI_MODE_NIGHT_MASK
                    if (night == next) return
                    night = next
                    WidgetExecutors.renderExecutor.execute {
                        ReactWidgetCenterEngine.reloadWidget(app, provider)
                    }
                }

                override fun onLowMemory() = Unit
            })
        }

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
            family: String? = null,
            configJson: String? = null,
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
                put("platform", "android")
                put("osVersion", android.os.Build.VERSION.RELEASE)
                put("fontScale", fontScale.toDouble())
                if (!family.isNullOrEmpty()) {
                    put("family", family)
                }
                if (!configJson.isNullOrEmpty()) {
                    val cfgObj = runCatching { JSONObject(configJson) }.getOrNull()
                    if (cfgObj != null && cfgObj.length() > 0) {
                        put("config", cfgObj)
                    }
                }
            }.toString()
        }
    }
}
