package com.appsent.widget

import android.appwidget.AppWidgetManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.util.Log
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * Non-exported (`android:exported="false"`) broadcast receiver for widget
 * action taps (`com.appsent.widget.ACTION`).
 *
 * Security: AppWidgetProvider receivers MUST be `exported="true"` so the system
 * launcher can send `APPWIDGET_UPDATE`. Routing action PendingIntents to THIS
 * non-exported receiver prevents third-party apps from forging action
 * broadcasts while still allowing launcher PendingIntents (which execute with
 * this app's UID) to deliver taps.
 *
 * Concurrency: executes all actions serially on [WidgetExecutors.actionExecutor]
 * (replacing unbounded `Thread.start()`), applies state mutations via atomic
 * diff-merge ([WidgetStorage.applyActionState]), and supports both sync and
 * async (`await fetch()`) actions within a bounded 8s deadline (< 10s broadcast
 * ANR window).
 */
class WidgetActionReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        if (android.os.Build.VERSION.SDK_INT < 31 || intent.action != WidgetActions.ACTION) return

        val name = intent.getStringExtra(WidgetActions.EXTRA_NAME)
        if (name.isNullOrEmpty()) {
            Log.e(TAG, "action broadcast missing name extra")
            return
        }
        val params = intent.getStringExtra(WidgetActions.EXTRA_PARAMS) ?: "{}"
        val widgetId = intent.getIntExtra(
            AppWidgetManager.EXTRA_APPWIDGET_ID,
            AppWidgetManager.INVALID_APPWIDGET_ID,
        )
        val providerFlat = intent.getStringExtra(WidgetActions.EXTRA_PROVIDER)
        val providerComponent = providerFlat?.let { ComponentName.unflattenFromString(it) }
        if (providerComponent == null || providerComponent.packageName != context.packageName) {
            Log.e(TAG, "action broadcast invalid/foreign provider component")
            return
        }

        val pending = goAsync()
        val appContext = context.applicationContext
        val debuggable = ReactWidgetCenterEngine.isDebuggable(appContext)

        WidgetExecutors.actionExecutor.execute {
            try {
                val provider = instantiateProvider(providerComponent)
                if (provider == null) {
                    Log.e(TAG, "WidgetActionReceiver: cannot instantiate ${providerComponent.className}")
                    return@execute
                }
                val host = provider.hostFor(appContext)
                val storage = WidgetStorage(appContext)
                val before = storage.load()

                val result = host.invokeAction(
                    name = name,
                    paramsJson = params,
                    storageJson = before,
                    deadlineMs = WidgetHost.DEFAULT_ACTION_DEADLINE_MS,
                )
                logActionResult(name, result, debuggable)

                extractState(result, debuggable)?.let { afterState ->
                    val updated = storage.applyActionState(before, afterState)
                    if (updated != before) {
                        ReactWidgetCenterEngine.reloadWidget(appContext, null)
                        return@execute
                    }
                }

                if (widgetId != AppWidgetManager.INVALID_APPWIDGET_ID) {
                    provider.rerenderAfterAction(appContext, widgetId, host)
                }
            } catch (t: Throwable) {
                Log.e(TAG, "action '$name' execution failed", t)
            } finally {
                pending?.finish()
            }
        }
    }

    private fun logActionResult(name: String, resultJson: String, debuggable: Boolean) {
        if (debuggable) {
            Log.i(TAG, "action '$name' -> $resultJson")
            return
        }
        // Release builds: never log plaintext WidgetStorage `state` payloads.
        val ok = runCatching {
            Json.parseToJsonElement(resultJson).jsonObject["ok"]?.jsonPrimitive?.booleanOrNull
        }.getOrNull()
        Log.i(TAG, "action '$name' ok=${ok ?: "unknown"}")
    }

    private fun extractState(resultJson: String, debuggable: Boolean): String? = try {
        val state = Json.parseToJsonElement(resultJson).jsonObject["state"]
        if (state == null || state is JsonNull) null else state.toString()
    } catch (e: Exception) {
        if (debuggable) {
            Log.e(TAG, "bad action result: $resultJson", e)
        } else {
            Log.e(TAG, "bad action result (bytes=${resultJson.length})", e)
        }
        null
    }

    private fun instantiateProvider(component: ComponentName): BaseWidgetProvider? = try {
        val clazz = Class.forName(component.className)
        if (BaseWidgetProvider::class.java.isAssignableFrom(clazz)) {
            clazz.getDeclaredConstructor().newInstance() as BaseWidgetProvider
        } else {
            null
        }
    } catch (t: Throwable) {
        Log.e(TAG, "WidgetActionReceiver: failed to instantiate ${component.className}", t)
        null
    }

    private companion object {
        const val TAG = "rnwidget"
    }
}
