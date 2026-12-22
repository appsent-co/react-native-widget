package com.appsent.widget

import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.util.Base64
import android.util.Log
import org.json.JSONObject
import java.io.File

/**
 * App-push entry point for widget state. Plain Kotlin (no React/TurboModule
 * dependency) so it is directly callable and testable; [ReactWidgetCenterModule]
 * delegates to it for real RN apps.
 *
 * The render is a pure function of (loaded data + props + [WidgetStorage]).
 * App push goes through the same sink as a widget tap:
 *   1. Write the shared store the renderer reads — [WidgetStorage] (Jetpack
 *      DataStore), the same blob [BaseWidgetProvider] loads to render and saves
 *      after a tap.
 *   2. Broadcast `ACTION_APPWIDGET_UPDATE` to the widget provider, routing into
 *      [BaseWidgetProvider.onUpdate] -> a fresh render against the new state.
 *
 * This object runs in the host RN app process, where DataStore is the same
 * singleton-per-process the provider's Hermes boot uses; safe only because the
 * provider boots Hermes in the app process. Calls block briefly on DataStore
 * I/O, so callers should be off the main thread; the React module wrapper hops
 * to a background executor.
 *
 * `widgetId` is the widget's provider kind (a provider class name or a
 * fully-qualified `pkg/Class` component), not an `appWidgetId` int. `null`
 * targets every RNWidget provider — all installed AppWidget instances of every
 * [BaseWidgetProvider] (mirrors iOS `reloadAllTimelines()`). A non-null id
 * scopes the reload to that one provider (mirrors iOS `reloadTimelines(ofKind:)`).
 *
 * Each merge and action diff runs in one DataStore transaction. Independent
 * keys survive concurrent edits. The last commit wins for the same key.
 */
object ReactWidgetCenterEngine {

    private const val TAG = "rnwidget"

    /**
     * Replace the persisted widget state WHOLESALE, then ask the OS to re-render.
     * [stateJson] must be a JSON object string (the full new blob). The renderer
     * reads this exact store, so the next render reflects it.
     */
    fun setWidgetState(context: Context, widgetId: String?, stateJson: String) {
        val appContext = context.applicationContext
        val debuggable = isDebuggable(appContext)
        val normalized = normalizeObjectJson(stateJson, debuggable)
        WidgetStorage(appContext).save(normalized)
        if (debuggable) {
            Log.i(TAG, "ReactWidgetCenter.setWidgetState(id=${widgetId ?: "*"}) -> $normalized")
        } else {
            Log.i(TAG, "ReactWidgetCenter.setWidgetState(id=${widgetId ?: "*"}) bytes=${normalized.length}")
        }
        reloadWidget(appContext, widgetId)
    }

    /**
     * Shallow-merge [patchJson]'s top-level keys into the persisted state
     * atomically inside a single DataStore transaction, then re-render.
     */
    fun mergeWidgetState(context: Context, widgetId: String?, patchJson: String) {
        val appContext = context.applicationContext
        val debuggable = isDebuggable(appContext)
        val merged = WidgetStorage(appContext).merge(patchJson)
        if (debuggable) {
            Log.i(TAG, "ReactWidgetCenter.mergeWidgetState(id=${widgetId ?: "*"}) patch=$patchJson -> $merged")
        } else {
            Log.i(TAG, "ReactWidgetCenter.mergeWidgetState(id=${widgetId ?: "*"}) bytes=${merged.length}")
        }
        reloadWidget(appContext, widgetId)
    }

    /**
     * Read the persisted widget state as a JSON object string. Returns the stored
     * blob (or "{}" when unset) — the same value the renderer loads. Never throws.
     */
    fun getWidgetState(context: Context, @Suppress("UNUSED_PARAMETER") widgetId: String?): String =
        WidgetStorage(context.applicationContext).load()

    /**
     * Ask the OS to re-render without changing state: broadcast
     * `ACTION_APPWIDGET_UPDATE` to each targeted provider with its current
     * instance ids, routing into [BaseWidgetProvider.onUpdate] -> a fresh render
     * against the current store.
     *
     * [widgetId] resolution:
     *   - null  -> every installed AppWidget provider in this app (reload all,
     *              mirroring iOS reloadAllTimelines()).
     *   - "pkg/Class" or "Class" or "...ClassSuffix" -> only providers whose
     *              flattened component / class name matches (mirroring
     *              reloadTimelines(ofKind:)).
     */
    fun reloadWidget(context: Context, widgetId: String?) {
        if (android.os.Build.VERSION.SDK_INT < 31) return
        val appContext = context.applicationContext
        val manager = AppWidgetManager.getInstance(appContext)
        val providers = manager.installedProviders
            .filter { it.provider.packageName == appContext.packageName }
            .filter { widgetId == null || matchesId(it.provider.flattenToString(), it.provider.className, widgetId) }

        if (providers.isEmpty()) {
            Log.i(TAG, "ReactWidgetCenter.reloadWidget(id=${widgetId ?: "*"}) -> no matching installed providers")
            return
        }

        for (info in providers) {
            val component = info.provider
            val ids = manager.getAppWidgetIds(component)
            if (ids.isEmpty()) continue
            val intent = Intent(AppWidgetManager.ACTION_APPWIDGET_UPDATE)
                .setComponent(component)
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, ids)
            appContext.sendBroadcast(intent)
            Log.i(
                TAG,
                "ReactWidgetCenter.reloadWidget -> ACTION_APPWIDGET_UPDATE $component ids=${ids.joinToString()}",
            )
        }
    }

    /**
     * DEV-ONLY: stage a freshly-built widget bundle (raw JS source) so the next
     * render evaluates it instead of the asset-embedded bundle. Writes only — it
     * never triggers a reload (JS calls [reloadWidget] separately, mirroring iOS).
     *
     * The bundle is written to the single shared dev path
     * `<filesDir>/rnw-dev-v3/<install>/widget.bundle.js` ([devBundleFile]); the render path
     * ([HermesWidgetHost.bundleBytes]) prefers it under the same debuggable gate.
     * Full Hermes (hermes-android) compiles `.js` SOURCE directly, so the default
     * hot-reload path stages plain JS (no hermesc / `.hbc`); the host mmaps/reads
     * whatever bytes are there and Hermes auto-detects source vs bytecode (see
     * [stageDevBundleBytecode] for the opt-in bytecode path).
     *
     * Gated on `FLAG_DEBUGGABLE` — NOT a library `BuildConfig.DEBUG`, which is
     * unreliable across the lib/app boundary. In a non-debuggable (release) build
     * this is a hard no-op: release builds must never write the staged file.
     *
     * [widgetId] is informational here (the staged file is shared by all widgets,
     * matching iOS); it is only logged.
     */
    fun stageDevBundle(context: Context, bundleJs: String, widgetId: String? = null) {
        if (!isDebuggable(context)) {
            // Release builds never write the staged dev bundle.
            return
        }
        val file = devBundleFile(context) ?: return
        file.writeAtomically(bundleJs.toByteArray(Charsets.UTF_8))
        Log.i(
            TAG,
            "ReactWidgetCenter.stageDevBundle(id=${widgetId ?: "*"}, source) -> ${file.absolutePath} (${bundleJs.length} chars)",
        )
    }

    /**
     * DEV-ONLY: stage a freshly-built widget bundle as Hermes BYTECODE. The bytes
     * arrive base64-encoded (the RN bridge can't carry raw binary); we decode and
     * write them to the SAME shared dev path [stageDevBundle] writes. The host
     * mmaps that file and Hermes auto-detects bytecode vs. source from its magic,
     * so no rename is needed. This is the opt-in dev-bytecode path
     * (`enableWidgetHotReload({ bytecode: true })`) used to measure the host's
     * real memory without the source parse/compile transient. Same `FLAG_DEBUGGABLE`
     * gate; a no-op in release (and on a malformed payload).
     */
    fun stageDevBundleBytecode(context: Context, bytecodeBase64: String, widgetId: String? = null) {
        if (!isDebuggable(context)) {
            // Release builds never write the staged dev bundle.
            return
        }
        val bytes = try {
            Base64.decode(bytecodeBase64, Base64.DEFAULT)
        } catch (e: IllegalArgumentException) {
            Log.e(TAG, "ReactWidgetCenter.stageDevBundleBytecode: invalid base64 payload; ignoring", e)
            return
        }
        val file = devBundleFile(context) ?: return
        file.writeAtomically(bytes)
        Log.i(
            TAG,
            "ReactWidgetCenter.stageDevBundleBytecode(id=${widgetId ?: "*"}) -> ${file.absolutePath} (${bytes.size} bytes)",
        )
    }

    /** Match a provider against the caller's id: full flattened component, exact
     *  class name, or a suffix of the class name (so "ExampleWidgetProvider"
     *  matches "com.appsent.widget.example.ExampleWidgetProvider"). */
    private fun matchesId(flattened: String, className: String, id: String): Boolean =
        flattened == id || className == id || className.endsWith(".$id") || className.endsWith(id)

    private fun parseObject(json: String, debuggable: Boolean): JSONObject = try {
        JSONObject(json)
    } catch (e: Exception) {
        if (debuggable) {
            Log.e(TAG, "ReactWidgetCenter: bad object json, treating as empty: $json", e)
        } else {
            Log.e(TAG, "ReactWidgetCenter: bad object json (bytes=${json.length}), treating as empty", e)
        }
        JSONObject()
    }

    private fun normalizeObjectJson(json: String, debuggable: Boolean): String =
        parseObject(json, debuggable).toString()

    // Package replacement preserves filesDir and can reuse the same versionCode.
    @Suppress("DEPRECATION")
    internal fun devBundleFile(context: Context): File? {
        val app = context.applicationContext
        val updated = try {
            app.packageManager.getPackageInfo(app.packageName, 0).lastUpdateTime
        } catch (_: android.content.pm.PackageManager.NameNotFoundException) {
            return null
        }
        return devBundleFile(app.filesDir, updated)
    }

    internal fun devBundleFile(filesDir: File, updated: Long): File? =
        if (updated > 0) File(filesDir, "rnw-dev-v3/$updated/widget.bundle.js") else null

    /** True only when the host app is debuggable (`FLAG_DEBUGGABLE`). The dev-bundle
     *  write AND read are gated on this — NOT a library `BuildConfig.DEBUG`, which
     *  is unreliable across the lib/app boundary. `internal` so the read path
     *  ([HermesWidgetHost]) uses the IDENTICAL gate as the write. */
    internal fun isDebuggable(context: Context): Boolean =
        (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
}
