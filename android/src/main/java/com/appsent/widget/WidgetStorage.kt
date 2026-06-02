package com.appsent.widget

import android.content.Context
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking

// One DataStore per process — the delegate enforces singleton-per-name, so
// every WidgetStorage instance shares the same underlying store.
private val Context.rnwDataStore by preferencesDataStore(name = "rnw_widget")

/**
 * Persistent WidgetStorage, backed by Jetpack DataStore (Preferences). The whole
 * widget state is a single JSON blob under one key — the native side stays
 * schema-agnostic; the JS storage module (src/storage.ts) owns the shape.
 *
 * The action loop: [BaseWidgetProvider] [load]s the blob, passes it into the
 * action (which mutates + returns new state), [save]s the result, then
 * re-renders (a fresh [load] feeds the render, so the new value is drawn).
 *
 * Read/write block on purpose: callers are already on a background thread
 * (goAsync) and need the value synchronously.
 */
class WidgetStorage(private val context: Context) {

    fun load(): String = runBlocking {
        context.rnwDataStore.data.first()[STATE_KEY] ?: "{}"
    }

    fun save(json: String) {
        runBlocking { context.rnwDataStore.edit { it[STATE_KEY] = json } }
    }

    private companion object {
        val STATE_KEY = stringPreferencesKey("state")
    }
}
