package com.appsent.widget

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.util.Log
import com.appsent.widget.model.WidgetTree
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonObject

/**
 * Base AppWidgetProvider that drives the full pipe: get the serialized tree from
 * a [WidgetHost], translate it to RemoteViews, and push it for each widget id.
 *
 * Concrete widgets subclass this and supply a host (and later, per-widget props
 * read from WidgetStorage). The provider runs in the APP's process (a broadcast
 * receiver), so a host that boots Hermes — for both render and action taps — is
 * fine here.
 */
abstract class BaseWidgetProvider : AppWidgetProvider() {

    /** Where the serialized tree comes from (asset now, Hermes in Phase 1b). */
    protected abstract fun createHost(context: Context): WidgetHost

    /** Props passed to the render entry. Phase 3 reads these from WidgetStorage. */
    protected open fun rootProps(context: Context): String = WidgetHost.EMPTY_PROPS

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray,
    ) {
        // onUpdate is dispatched on the app's MAIN thread; the render path boots
        // Hermes, so move it off-main and hold the broadcast open with goAsync().
        runOffMain(context) { appContext ->
            val host = createHost(appContext)
            appWidgetIds.forEach { id -> renderToWidget(appContext, appWidgetManager, host, id) }
        }
    }

    /**
     * Action taps arrive here as a [WidgetActions.ACTION] broadcast (from the
     * PendingIntent the adapter wired). Run the handler in a one-shot Hermes,
     * then re-render the widget so any state change surfaces. (Phase 2 has no
     * persistent state yet, so the re-render is visually a no-op — it proves the
     * loop; Phase 3 adds WidgetStorage.)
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
        val storage = WidgetStorage(appContext).load()
        val serialized = host.render(rootProps(appContext), w, h, storage)
        val action = ActionContext(id, ComponentName(appContext, javaClass))
        val remoteViews = WidgetRenderer(appContext).render(WidgetTree.parse(serialized), action)
        manager.updateAppWidget(id, remoteViews)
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
