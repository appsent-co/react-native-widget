package com.appsent.widget

import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.util.Base64
import android.util.Log
import org.json.JSONObject
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption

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
 * Multi-writer note: the app's mergeWidgetState and a widget tap both mutate the
 * one storage blob, so semantics are last-writer-wins. The read-modify-write in
 * [mergeWidgetState] is not transactional across writers, but in practice both
 * run in the app process and DataStore serializes its own edits; the blob is
 * small and writes are rare.
 */
object ReactWidgetCenterEngine {

    private const val TAG = "rnwidget"

    /**
     * Replace the persisted widget state WHOLESALE, then ask the OS to re-render.
     * [stateJson] must be a JSON object string (the full new blob). The renderer
     * reads this exact store, so the next render reflects it.
     */
    fun setWidgetState(context: Context, widgetId: String?, stateJson: String) {
        val normalized = normalizeObjectJson(stateJson)
        WidgetStorage(context.applicationContext).save(normalized)
        Log.i(TAG, "ReactWidgetCenter.setWidgetState(id=${widgetId ?: "*"}) -> $normalized")
        reloadWidget(context, widgetId)
    }

    /**
     * Shallow-merge [patchJson]'s top-level keys into the persisted state
     * (read-modify-write), then re-render. Only the changed keys are sent;
     * existing keys not in the patch are preserved. A `null` patch value deletes
     * that key, so callers can clear a field.
     */
    fun mergeWidgetState(context: Context, widgetId: String?, patchJson: String) {
        val appContext = context.applicationContext
        val storage = WidgetStorage(appContext)
        val current = parseObject(storage.load())
        val patch = parseObject(patchJson)
        // Top-level shallow merge: patch keys overwrite; explicit JSON null deletes.
        val keys = patch.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            if (patch.isNull(key)) {
                current.remove(key)
            } else {
                current.put(key, patch.get(key))
            }
        }
        val merged = current.toString()
        storage.save(merged)
        Log.i(TAG, "ReactWidgetCenter.mergeWidgetState(id=${widgetId ?: "*"}) patch=$patchJson -> $merged")
        reloadWidget(context, widgetId)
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
     * `<filesDir>/rnw-dev/widget.bundle.js` ([devBundleFile]); the render path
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
        val file = devBundleFile(context.applicationContext)
        writeStagedBytes(file, bundleJs.toByteArray(Charsets.UTF_8))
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
        val file = devBundleFile(context.applicationContext)
        writeStagedBytes(file, bytes)
        Log.i(
            TAG,
            "ReactWidgetCenter.stageDevBundleBytecode(id=${widgetId ?: "*"}) -> ${file.absolutePath} (${bytes.size} bytes)",
        )
    }

    /**
     * Atomically write the staged dev-bundle bytes (source or bytecode) to [file].
     * A concurrent render — a periodic refresh (RefreshScheduler / WorkManager) can
     * fire a read via [HermesWidgetHost.bundleBytes] while we write — must never
     * observe a half-written bundle: stage a sibling temp file, then ATOMIC_MOVE it
     * over the target. The temp lives in the SAME dir (same filesystem), and the
     * library targets API 31+ (Files.move ATOMIC_MOVE needs API 26+), so the atomic
     * replace is guaranteed; on the off chance it throws we clean up the temp and
     * let the caller's try/catch log it.
     */
    private fun writeStagedBytes(file: File, bytes: ByteArray) {
        file.parentFile?.mkdirs()
        val tmp = File(file.parentFile, "${file.name}.tmp")
        tmp.writeBytes(bytes)
        try {
            Files.move(
                tmp.toPath(),
                file.toPath(),
                StandardCopyOption.ATOMIC_MOVE,
                StandardCopyOption.REPLACE_EXISTING,
            )
        } catch (e: Exception) {
            tmp.delete()
            throw e
        }
    }

    /** Match a provider against the caller's id: full flattened component, exact
     *  class name, or a suffix of the class name (so "ExampleWidgetProvider"
     *  matches "com.appsent.widget.example.ExampleWidgetProvider"). */
    private fun matchesId(flattened: String, className: String, id: String): Boolean =
        flattened == id || className == id || className.endsWith(".$id") || className.endsWith(id)

    /** Parse a JSON object string defensively; a malformed/empty/non-object blob
     *  becomes an empty object so the merge/read paths never throw. */
    private fun parseObject(json: String): JSONObject = try {
        JSONObject(json)
    } catch (e: Exception) {
        Log.e(TAG, "ReactWidgetCenter: bad object json, treating as empty: $json", e)
        JSONObject()
    }

    /** Re-serialize through JSONObject so we persist a canonical object blob even
     *  if the caller sent whitespace/extra text; non-objects collapse to "{}". */
    private fun normalizeObjectJson(json: String): String = parseObject(json).toString()

    /** The single shared dev-bundle path the staged source is written to and the
     *  render path reads from: `<filesDir>/rnw-dev/widget.bundle.js`. Mirrors the
     *  iOS App-Group `rnw-dev/widget.bundle.js`. `internal` so [HermesWidgetHost]
     *  resolves the SAME path (one source of truth, no duplicated string). */
    internal fun devBundleFile(context: Context): File =
        File(File(context.applicationContext.filesDir, "rnw-dev"), "widget.bundle.js")

    /** True only when the host app is debuggable (`FLAG_DEBUGGABLE`). The dev-bundle
     *  write AND read are gated on this — NOT a library `BuildConfig.DEBUG`, which
     *  is unreliable across the lib/app boundary. `internal` so the read path
     *  ([HermesWidgetHost]) uses the IDENTICAL gate as the write. */
    internal fun isDebuggable(context: Context): Boolean =
        (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
}
