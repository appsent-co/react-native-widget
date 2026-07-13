package com.appsent.widget

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.util.Log
import android.widget.RemoteViews
import com.appsent.widget.model.WidgetTree
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonObject

/**
 * Base AppWidgetProvider that drives the full pipe: get the serialized tree from
 * a [WidgetHost], translate it to RemoteViews, and push it for each widget id.
 *
 * Concrete widgets subclass this and supply a host. The provider runs in the
 * app's process (a broadcast receiver), so a host that boots Hermes — for both
 * render and action taps — is fine here.
 */
abstract class BaseWidgetProvider : AppWidgetProvider() {

    /** Where the serialized tree comes from. */
    protected abstract fun createHost(context: Context): WidgetHost

    /** Props passed to the render entry. */
    protected open fun rootProps(context: Context): String = WidgetHost.EMPTY_PROPS

    /** Data-driven widgets (those with a `defineLoader`) run loadAndRender (loader →
     *  fetch → data → render) instead of a static render. Default: static. */
    protected open fun isDataDriven(): Boolean = false

    /** The registered widget name, threaded into the loader ctx (`ctx.widget`).
     *  Null = the default widget. */
    protected open fun widgetName(): String? = null

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray,
    ) {
        // onUpdate is dispatched on the app's MAIN thread; the render path boots
        // Hermes, so move it off-main and hold the broadcast open with goAsync().
        runOffMain(context) { appContext ->
            val host = createHost(appContext)
            // Read the declarative refresh policy once per update (it boots
            // Hermes, same as render) and schedule WorkManager refresh for each
            // widget id. The Worker re-triggers ACTION_APPWIDGET_UPDATE, which
            // comes back here for a fresh render.
            val policy = readRefreshPolicy(host)
            val provider = ComponentName(appContext, javaClass)
            appWidgetIds.forEach { id ->
                renderToWidget(appContext, appWidgetManager, host, id)
                RefreshScheduler.schedule(appContext, provider, id, policy)
            }
        }
    }

    /**
     * The launcher reports the widget's true cell size here — once just after
     * first placement (onUpdate often fires earlier, with empty options, so that
     * render falls back to [cellSizeDp]'s default), and again on every user
     * resize. Re-render at the new size so a `flex: 1` root fills the cell instead
     * of staying stuck at the placeholder default. The refresh policy was already
     * scheduled in onUpdate, so a pure resize only needs the re-render.
     */
    override fun onAppWidgetOptionsChanged(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        newOptions: Bundle,
    ) {
        // Boots Hermes -> off the main thread, broadcast held open with goAsync().
        // cellSizeDp reads the now-populated options back from appWidgetManager.
        runOffMain(context) { appContext ->
            renderToWidget(appContext, appWidgetManager, createHost(appContext), appWidgetId)
        }
    }

    /** Read and decode this provider's RefreshPolicy via the host's readPolicy.
     *  Failures fall back to never (no refresh). */
    private fun readRefreshPolicy(host: WidgetHost): RefreshScheduler.RefreshPolicy = try {
        val json = host.readPolicy()
        Log.i(TAG, "readPolicy -> $json")
        RefreshScheduler.decode(json)
    } catch (t: Throwable) {
        Log.e(TAG, "readPolicy failed", t)
        RefreshScheduler.RefreshPolicy.Never
    }

    /** Cancel any scheduled refresh work when the last widget instance is removed. */
    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        val provider = ComponentName(context, javaClass)
        appWidgetIds.forEach { id -> RefreshScheduler.cancel(context, provider, id) }
        super.onDeleted(context, appWidgetIds)
    }

    /**
     * Action taps arrive here as a [WidgetActions.ACTION] broadcast (from the
     * PendingIntent the adapter wired). Run the handler in a one-shot Hermes,
     * then re-render the widget so any state change surfaces.
     */
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != WidgetActions.ACTION) {
            super.onReceive(context, intent)
            return
        }
        val name = intent.getStringExtra(WidgetActions.EXTRA_NAME)
        if (name == null) {
            Log.e(TAG, "action broadcast missing name extra")
            return
        }
        val params = intent.getStringExtra(WidgetActions.EXTRA_PARAMS) ?: "{}"
        val id = intent.getIntExtra(
            AppWidgetManager.EXTRA_APPWIDGET_ID,
            AppWidgetManager.INVALID_APPWIDGET_ID,
        )
        runOffMain(context) { appContext ->
            val host = createHost(appContext)
            val storage = WidgetStorage(appContext)
            // Pass the current state in; persist whatever the handler mutated.
            val result = host.invokeAction(name, params, storage.load())
            Log.i(TAG, "action '$name' -> $result")
            extractState(result)?.let { storage.save(it) }
            // Re-render: a fresh load feeds the render, so the new value is drawn.
            if (id != AppWidgetManager.INVALID_APPWIDGET_ID) {
                renderToWidget(appContext, AppWidgetManager.getInstance(appContext), host, id)
            }
        }
    }

    private fun renderToWidget(
        appContext: Context,
        manager: AppWidgetManager,
        host: WidgetHost,
        id: Int,
    ) {
        val (w, h) = cellSizeDp(manager, id)
        val serialized = serializeTree(appContext, host, w, h)
        val action = ActionContext(id, ComponentName(appContext, javaClass))
        val remoteViews = WidgetRenderer(appContext).render(WidgetTree.parse(serialized), action)
        manager.updateAppWidget(id, remoteViews)
    }

    /**
     * Render this provider's widget to a [RemoteViews] for a PREVIEW (the launcher
     * picker via AppWidgetManager.setWidgetPreview, API 35+). Reuses the EXACT
     * render pipeline as [renderToWidget] — same host, same default [rootProps],
     * but at a caller-supplied cell size, with NO ActionContext (a picker preview
     * is non-interactive, so click intents are omitted), and STATIC ONLY: even a
     * data-driven widget renders its static placeholder rather than running its
     * loader, so the preview push never blocks on the network (matching
     * WidgetPreviewRenderer's snapshot policy — "no network in the picker").
     * Boots Hermes, so call OFF the main thread.
     */
    internal fun renderPreviewRemoteViews(
        appContext: Context,
        host: WidgetHost,
        widthDp: Int,
        heightDp: Int,
    ): RemoteViews {
        val serialized = serializeTree(appContext, host, widthDp, heightDp, staticOnly = true)
        // No ActionContext: a preview can't be interactive in the picker.
        return WidgetRenderer(appContext).render(WidgetTree.parse(serialized), action = null)
    }

    /** Same-package bridge so the preview publisher can obtain this provider's
     *  host without widening the protected [createHost]. */
    internal fun hostFor(context: Context): WidgetHost = createHost(context)

    /**
     * Shared tree production for both live render and preview: data-driven widgets
     * run their async loader (fetch → data) before the render; static widgets
     * render straight from props. The loader ctx mirrors iOS
     * RNWidgetRuntime.loadAndRender:
     * {"storage":<storage>,"width":w,"height":h[,"widget":"<name>"]}.
     *
     * [staticOnly] forces the static path even for a data-driven widget — used by
     * the preview render so a picker preview never blocks on the network.
     */
    private fun serializeTree(
        appContext: Context,
        host: WidgetHost,
        w: Int,
        h: Int,
        staticOnly: Boolean = false,
    ): String {
        val storage = WidgetStorage(appContext).load()
        return if (isDataDriven() && !staticOnly) {
            val ctx = buildString {
                append("{\"storage\":").append(storage)
                append(",\"width\":").append(w)
                append(",\"height\":").append(h)
                widgetName()?.let { append(",\"widget\":\"").append(it).append("\"") }
                append("}")
            }
            host.loadAndRender(rootProps(appContext), w, h, storage, ctx)
        } else {
            host.render(rootProps(appContext), w, h, storage)
        }
    }

    /** Pull the `state` object out of an action result envelope, as a JSON
     *  string to persist; null if the action didn't mutate storage. */
    private fun extractState(resultJson: String): String? = try {
        val state = Json.parseToJsonElement(resultJson).jsonObject["state"]
        if (state == null || state is JsonNull) null else state.toString()
    } catch (e: Exception) {
        Log.e(TAG, "bad action result: $resultJson", e)
        null
    }

    /** Run [block] on a background thread, holding the broadcast open (~10s). */
    private fun runOffMain(context: Context, block: (Context) -> Unit) {
        val pending = goAsync()
        val appContext = context.applicationContext
        Thread {
            try {
                block(appContext)
            } catch (t: Throwable) {
                Log.e(TAG, "widget work failed", t)
            } finally {
                pending.finish()
            }
        }.start()
    }

    /**
     * The widget cell size in dp. In portrait the current size is ~ (minWidth,
     * maxHeight); options can be empty (first add / pre-resize), so fall back to
     * a typical medium cell.
     */
    private fun cellSizeDp(manager: AppWidgetManager, id: Int): Pair<Int, Int> {
        val opts = manager.getAppWidgetOptions(id)
        val w = opts.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0)
        val h = opts.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0)
        return Pair(if (w > 0) w else DEFAULT_WIDTH_DP, if (h > 0) h else DEFAULT_HEIGHT_DP)
    }

    private companion object {
        const val TAG = "rnwidget"
        const val DEFAULT_WIDTH_DP = 250
        const val DEFAULT_HEIGHT_DP = 160
    }
}
