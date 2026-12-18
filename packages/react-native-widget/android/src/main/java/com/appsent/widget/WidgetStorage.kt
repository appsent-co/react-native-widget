package com.appsent.widget

import android.content.Context
import android.util.Log
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption

// One DataStore per process — the delegate enforces singleton-per-name, so
// every WidgetStorage instance shares the same underlying transactional store.
private val Context.rnwDataStore by preferencesDataStore(name = "rnw_widget")

/**
 * Persistent WidgetStorage, backed by Jetpack DataStore (Preferences), plus
 * atomic per-widget last-known-good (LKG) snapshot storage.
 *
 * All read-modify-write mutations (`merge`, `applyActionState`) execute inside
 * a single transactional `DataStore.edit { ... }` block so concurrent app-push
 * writes and widget actions never clobber each other.
 */
class WidgetStorage(private val context: Context) {

    private val appContext = context.applicationContext

    fun load(): String = runBlocking {
        appContext.rnwDataStore.data.first()[STATE_KEY] ?: "{}"
    }

    fun save(json: String) {
        runBlocking { appContext.rnwDataStore.edit { it[STATE_KEY] = json } }
    }

    /**
     * Atomically shallow-merge [patchJson]'s top-level keys into the persisted
     * state inside a single `DataStore.edit` transaction. Explicit JSON `null`
     * values delete the corresponding key. Returns the newly persisted blob.
     */
    fun merge(patchJson: String): String {
        val patch = parseObject(patchJson)
        var merged = "{}"
        runBlocking {
            appContext.rnwDataStore.edit { prefs ->
                val current = parseObject(prefs[STATE_KEY] ?: "{}")
                val keys = patch.keys()
                while (keys.hasNext()) {
                    val key = keys.next()
                    if (patch.isNull(key)) {
                        current.remove(key)
                    } else {
                        current.put(key, patch.get(key))
                    }
                }
                merged = current.toString()
                prefs[STATE_KEY] = merged
            }
        }
        return merged
    }

    /**
     * Apply the key-level diff between [beforeJson] (the snapshot passed into
     * an action) and [afterJson] (the mutated `state` returned by the action)
     * inside a single atomic `DataStore.edit` transaction. Concurrent updates
     * to *other* keys made while an async action was awaiting `fetch()` are
     * preserved rather than clobbered.
     */
    fun applyActionState(beforeJson: String, afterJson: String): String {
        val before = parseObject(beforeJson)
        val after = parseObject(afterJson)
        var updated = "{}"
        runBlocking {
            appContext.rnwDataStore.edit { prefs ->
                val latest = parseObject(prefs[STATE_KEY] ?: "{}")
                // Keys added or modified by the action overwrite latest.
                val afterKeys = after.keys()
                while (afterKeys.hasNext()) {
                    val key = afterKeys.next()
                    val newVal = after.opt(key)
                    val oldVal = before.opt(key)
                    if (!before.has(key) || !jsonValuesEqual(oldVal, newVal)) {
                        latest.put(key, newVal)
                    }
                }
                // Keys present before the action and removed by it are deleted.
                val beforeKeys = before.keys()
                while (beforeKeys.hasNext()) {
                    val key = beforeKeys.next()
                    if (!after.has(key)) {
                        latest.remove(key)
                    }
                }
                updated = latest.toString()
                prefs[STATE_KEY] = updated
            }
        }
        return updated
    }

    // --- Last-Known-Good (LKG) snapshot cache --------------------------------

    /** Atomically persist a widget's last-known-good serialized tree JSON. */
    fun saveLKG(widgetKey: String, treeJson: String) {
        try {
            val file = lkgFile(widgetKey)
            file.parentFile?.mkdirs()
            val tmp = File(file.parentFile, "${file.name}.tmp")
            tmp.writeText(treeJson, Charsets.UTF_8)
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
        } catch (t: Throwable) {
            Log.e(TAG, "WidgetStorage.saveLKG failed for $widgetKey", t)
        }
    }

    /** Load a widget's last-known-good serialized tree JSON, or null if none. */
    fun loadLKG(widgetKey: String): String? = try {
        val file = lkgFile(widgetKey)
        if (file.exists()) file.readText(Charsets.UTF_8).takeIf { it.isNotEmpty() } else null
    } catch (t: Throwable) {
        Log.e(TAG, "WidgetStorage.loadLKG failed for $widgetKey", t)
        null
    }

    /** Clear a widget's cached LKG snapshot. */
    fun clearLKG(widgetKey: String) {
        try {
            lkgFile(widgetKey).delete()
        } catch (_: Throwable) {
        }
    }

    /** Clear all cached LKG snapshots whose sanitized filename starts with [prefix]
     *  (used on widget deletion to remove all responsive size-scoped LKG entries). */
    fun clearLKGPrefix(prefix: String) {
        try {
            val safe = sanitizeKey(prefix)
            val dir = File(appContext.filesDir, "rnw-lkg")
            dir.listFiles()?.forEach { file ->
                if (file.name == "$safe.json" || file.name.startsWith("${safe}_")) {
                    file.delete()
                }
            }
        } catch (_: Throwable) {
        }
    }

    // --- Per-widget-instance configuration (`ctx.config`) --------------------

    /** Atomically persist per-instance widget configuration JSON (`"{...}"`)
     *  for [appWidgetId]. */
    fun saveWidgetConfig(appWidgetId: Int, configJson: String) {
        try {
            val normalized = parseObject(configJson).toString()
            val file = configFile(appWidgetId)
            file.parentFile?.mkdirs()
            val tmp = File(file.parentFile, "${file.name}.tmp")
            tmp.writeText(normalized, Charsets.UTF_8)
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
        } catch (t: Throwable) {
            Log.e(TAG, "WidgetStorage.saveWidgetConfig failed for id=$appWidgetId", t)
        }
    }

    /** Load per-instance widget configuration JSON for [appWidgetId], or null. */
    fun loadWidgetConfig(appWidgetId: Int): String? = try {
        val file = configFile(appWidgetId)
        if (file.exists()) file.readText(Charsets.UTF_8).takeIf { it.isNotEmpty() } else null
    } catch (t: Throwable) {
        Log.e(TAG, "WidgetStorage.loadWidgetConfig failed for id=$appWidgetId", t)
        null
    }

    /** Delete per-instance widget configuration when [appWidgetId] is removed. */
    fun clearWidgetConfig(appWidgetId: Int) {
        try {
            configFile(appWidgetId).delete()
        } catch (_: Throwable) {
        }
    }

    private fun sanitizeKey(key: String): String =
        key.ifEmpty { "default" }.replace(Regex("[^A-Za-z0-9_-]"), "_")

    private fun lkgFile(widgetKey: String): File =
        File(File(appContext.filesDir, "rnw-lkg"), "${sanitizeKey(widgetKey)}.json")

    private fun configFile(appWidgetId: Int): File =
        File(File(appContext.filesDir, "rnw-config"), "widget_$appWidgetId.json")

    private fun parseObject(json: String): JSONObject = try {
        JSONObject(json)
    } catch (_: Exception) {
        JSONObject()
    }

    /** Structural JSON equality (key-order-independent for JSONObject) so
     *  reordered nested objects never falsely trigger a write in
     *  [applyActionState] and clobber concurrent mutations. */
    private fun jsonValuesEqual(a: Any?, b: Any?): Boolean {
        if (a === b) return true
        val aNull = a == null || a === JSONObject.NULL
        val bNull = b == null || b === JSONObject.NULL
        if (aNull || bNull) return aNull && bNull
        if (a is Number && b is Number) return a.toDouble() == b.toDouble()
        if (a is JSONObject && b is JSONObject) {
            if (a.length() != b.length()) return false
            val keys = a.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                if (!b.has(k) || !jsonValuesEqual(a.opt(k), b.opt(k))) return false
            }
            return true
        }
        if (a is JSONArray && b is JSONArray) {
            if (a.length() != b.length()) return false
            for (i in 0 until a.length()) {
                if (!jsonValuesEqual(a.opt(i), b.opt(i))) return false
            }
            return true
        }
        return a == b
    }

    private companion object {
        const val TAG = "rnwidget"
        val STATE_KEY = stringPreferencesKey("state")
    }
}
