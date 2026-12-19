package com.appsent.widget

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.util.Log
import androidx.work.Constraints
import androidx.work.Data
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * Maps a widget's `RefreshPolicy` (returned inline from the single-boot
 * `renderWithPolicy` / `loadAndRenderWithPolicy`) onto WorkManager requests
 * whose [RefreshWorker] executes the widget update directly inside `doWork()`
 * — off the main thread AND off `BroadcastReceiver.goAsync()` (avoiding the
 * ~10s broadcast ANR limit for 20s network loaders).
 *
 * Network loaders (`requiresNetwork = true`) attach a
 * [NetworkType.CONNECTED] constraint so WorkManager defers work when offline
 * and wakes automatically once connectivity returns.
 */
object RefreshScheduler {

    /** A decoded RefreshPolicy. Mirrors the JS discriminated union. */
    sealed interface RefreshPolicy {
        object Never : RefreshPolicy
        data class After(val inMs: Long) : RefreshPolicy
        data class Periodic(val everyMs: Long) : RefreshPolicy
        data class AtDates(val dates: List<Long>) : RefreshPolicy
    }

    /** The OS's hard minimum interval for a [androidx.work.PeriodicWorkRequest]. */
    val PERIODIC_FLOOR_MS: Long = TimeUnit.MINUTES.toMillis(15)

    private const val TAG = "rnwidget"

    /** Decode the RefreshPolicy JSON. Malformed input falls back to [RefreshPolicy.Never]. */
    fun decode(json: String): RefreshPolicy = try {
        val obj = JSONObject(json)
        when (obj.optString("kind")) {
            "after" -> {
                val inMs = obj.optDouble("inMs", Double.NaN)
                if (inMs.isNaN()) RefreshPolicy.Never else RefreshPolicy.After(inMs.toLong())
            }
            "periodic" -> {
                val everyMs = obj.optDouble("everyMs", Double.NaN)
                if (everyMs.isNaN()) RefreshPolicy.Never else RefreshPolicy.Periodic(everyMs.toLong())
            }
            "atDates" -> {
                val arr = obj.optJSONArray("dates")
                val dates = buildList {
                    if (arr != null) for (i in 0 until arr.length()) add(arr.getDouble(i).toLong())
                }
                if (dates.isEmpty()) RefreshPolicy.Never else RefreshPolicy.AtDates(dates)
            }
            else -> RefreshPolicy.Never
        }
    } catch (e: Exception) {
        Log.e(TAG, "bad RefreshPolicy json", e)
        RefreshPolicy.Never
    }

    /**
     * Enqueue an immediate [RefreshWorker] execution for [appWidgetId] of
     * [provider]. Used by [BaseWidgetProvider.onUpdate] /
     * [BaseWidgetProvider.onAppWidgetOptionsChanged] for data-driven widgets so
     * `loadAndRender` (20s deadline) runs in WorkManager rather than inside
     * `goAsync()` (~10s ANR limit). Uses a distinct unique work name so it never
     * clobbers scheduled periodic work.
     */
    fun enqueueImmediate(
        context: Context,
        provider: ComponentName,
        appWidgetId: Int,
        requiresNetwork: Boolean = false,
    ): String {
        val wm = WorkManager.getInstance(context)
        val name = immediateName(provider, appWidgetId)
        val builder = OneTimeWorkRequestBuilder<RefreshWorker>()
            .setInputData(workData(provider, appWidgetId, isPeriodicTick = false))
        if (requiresNetwork) {
            builder.setConstraints(networkConstraints())
        }
        wm.enqueueUniqueWork(name, ExistingWorkPolicy.REPLACE, builder.build())
        Log.i(TAG, "RefreshScheduler: enqueued immediate '$name' requiresNetwork=$requiresNetwork")
        return name
    }

    /**
     * Schedule (or cancel) background refresh for [appWidgetId] of [provider]
     * according to [policy].
     *
     * When [fromPeriodicTick] is true and [policy] is still [RefreshPolicy.Periodic],
     * uses `ExistingPeriodicWorkPolicy.KEEP` without cancelling first so a
     * running periodic tick does not cancel itself and reset its interval.
     */
    fun schedule(
        context: Context,
        provider: ComponentName,
        appWidgetId: Int,
        policy: RefreshPolicy,
        requiresNetwork: Boolean = false,
        fromPeriodicTick: Boolean = false,
    ): List<String> {
        val wm = WorkManager.getInstance(context)
        val base = uniqueName(provider, appWidgetId)
        val constraints = if (requiresNetwork) networkConstraints() else Constraints.NONE

        if (fromPeriodicTick && policy is RefreshPolicy.Periodic) {
            val interval = policy.everyMs.coerceAtLeast(PERIODIC_FLOOR_MS)
            val req = PeriodicWorkRequestBuilder<RefreshWorker>(interval, TimeUnit.MILLISECONDS)
                .setConstraints(constraints)
                .setInputData(workData(provider, appWidgetId, isPeriodicTick = true))
                .build()
            wm.enqueueUniquePeriodicWork(base, ExistingPeriodicWorkPolicy.KEEP, req)
            return listOf(base)
        }

        // Clear prior scheduled work so policy changes take effect cleanly.
        wm.cancelUniqueWork(base)
        cancelDatedWork(wm, base)

        return when (policy) {
            is RefreshPolicy.Never -> {
                Log.i(TAG, "RefreshScheduler: '$base' policy=never -> cancelled, no work")
                emptyList()
            }

            is RefreshPolicy.After -> {
                val delay = policy.inMs.coerceAtLeast(0)
                val req = OneTimeWorkRequestBuilder<RefreshWorker>()
                    .setInitialDelay(delay, TimeUnit.MILLISECONDS)
                    .setConstraints(constraints)
                    .setInputData(workData(provider, appWidgetId, isPeriodicTick = false))
                    .build()
                wm.enqueueUniqueWork(base, ExistingWorkPolicy.REPLACE, req)
                Log.i(
                    TAG,
                    "RefreshScheduler: enqueued OneTime '$base' delay=${delay}ms requiresNetwork=$requiresNetwork",
                )
                listOf(base)
            }

            is RefreshPolicy.Periodic -> {
                val interval = policy.everyMs.coerceAtLeast(PERIODIC_FLOOR_MS)
                // Delay the first periodic tick by `interval` because this
                // widget just finished rendering; without initialDelay,
                // WorkManager fires a brand-new PeriodicWorkRequest at t=0,
                // causing an immediate duplicate Hermes boot + network fetch.
                val req = PeriodicWorkRequestBuilder<RefreshWorker>(interval, TimeUnit.MILLISECONDS)
                    .setInitialDelay(interval, TimeUnit.MILLISECONDS)
                    .setConstraints(constraints)
                    .setInputData(workData(provider, appWidgetId, isPeriodicTick = true))
                    .build()
                wm.enqueueUniquePeriodicWork(base, ExistingPeriodicWorkPolicy.UPDATE, req)
                Log.i(
                    TAG,
                    "RefreshScheduler: enqueued Periodic '$base' every=${interval}ms requiresNetwork=$requiresNetwork",
                )
                listOf(base)
            }

            is RefreshPolicy.AtDates -> {
                val now = System.currentTimeMillis()
                val names = mutableListOf<String>()
                policy.dates
                    .filter { it > now }
                    .distinct()
                    .sorted()
                    .take(MAX_DATED_WORK)
                    .forEachIndexed { i, epochMs ->
                        val name = "$base#date$i"
                        val req = OneTimeWorkRequestBuilder<RefreshWorker>()
                            .setInitialDelay(epochMs - now, TimeUnit.MILLISECONDS)
                            .setConstraints(constraints)
                            .setInputData(workData(provider, appWidgetId, isPeriodicTick = false))
                            .build()
                        wm.enqueueUniqueWork(name, ExistingWorkPolicy.REPLACE, req)
                        names += name
                    }
                Log.i(TAG, "RefreshScheduler: enqueued ${names.size} dated OneTime work for '$base'")
                names
            }
        }
    }

    /** Cancel all scheduled and immediate refresh work for a widget id. */
    fun cancel(context: Context, provider: ComponentName, appWidgetId: Int) {
        val wm = WorkManager.getInstance(context)
        val base = uniqueName(provider, appWidgetId)
        wm.cancelUniqueWork(base)
        wm.cancelUniqueWork(immediateName(provider, appWidgetId))
        cancelDatedWork(wm, base)
    }

    // --- internals -------------------------------------------------------------

    private fun networkConstraints(): Constraints =
        Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()

    private fun uniqueName(provider: ComponentName, appWidgetId: Int): String =
        "rnw-refresh:${provider.className}:$appWidgetId"

    private fun immediateName(provider: ComponentName, appWidgetId: Int): String =
        "rnw-refresh-now:${provider.className}:$appWidgetId"

    private fun cancelDatedWork(wm: WorkManager, base: String) {
        for (i in 0 until MAX_DATED_WORK) wm.cancelUniqueWork("$base#date$i")
    }

    private fun workData(
        provider: ComponentName,
        appWidgetId: Int,
        isPeriodicTick: Boolean,
    ): Data =
        Data.Builder()
            .putString(KEY_PROVIDER, provider.className)
            .putString(KEY_PACKAGE, provider.packageName)
            .putInt(KEY_WIDGET_ID, appWidgetId)
            .putBoolean(KEY_PERIODIC_TICK, isPeriodicTick)
            .build()

    private const val MAX_DATED_WORK = 32
    const val KEY_PROVIDER = "rnw_provider"
    const val KEY_PACKAGE = "rnw_package"
    const val KEY_WIDGET_ID = "rnw_widget_id"
    const val KEY_PERIODIC_TICK = "rnw_periodic_tick"
}

/**
 * WorkManager Worker that runs the widget's single-boot render (or network
 * `loadAndRender`) DIRECTLY inside [doWork], completely off `goAsync()` so
 * 20-second network loaders never hit Android's ~10-second BroadcastReceiver
 * ANR wall.
 */
class RefreshWorker(
    appContext: Context,
    params: WorkerParameters,
) : Worker(appContext, params) {

    override fun doWork(): Result {
        if (android.os.Build.VERSION.SDK_INT < 31) return Result.success()
        val providerClass = inputData.getString(RefreshScheduler.KEY_PROVIDER)
        val pkg = inputData.getString(RefreshScheduler.KEY_PACKAGE) ?: applicationContext.packageName
        val widgetId = inputData.getInt(
            RefreshScheduler.KEY_WIDGET_ID,
            AppWidgetManager.INVALID_APPWIDGET_ID,
        )
        val isPeriodicTick = inputData.getBoolean(RefreshScheduler.KEY_PERIODIC_TICK, false)
        if (providerClass == null || widgetId == AppWidgetManager.INVALID_APPWIDGET_ID) {
            Log.e(TAG, "RefreshWorker missing provider/widgetId input")
            return Result.failure()
        }
        if (pkg != applicationContext.packageName) {
            Log.e(TAG, "RefreshWorker rejected foreign package $pkg")
            return Result.failure()
        }
        val provider = instantiateProvider(providerClass)
        if (provider == null) {
            Log.e(TAG, "RefreshWorker cannot instantiate $providerClass")
            return Result.failure()
        }
        return try {
            provider.performUpdateInWorker(
                appContext = applicationContext,
                appWidgetId = widgetId,
                fromPeriodicTick = isPeriodicTick,
            )
            Result.success()
        } catch (t: Throwable) {
            Log.e(TAG, "RefreshWorker update failed for $providerClass id=$widgetId", t)
            Result.retry()
        }
    }

    private fun instantiateProvider(className: String): BaseWidgetProvider? = try {
        val clazz = Class.forName(className)
        if (BaseWidgetProvider::class.java.isAssignableFrom(clazz)) {
            clazz.getDeclaredConstructor().newInstance() as BaseWidgetProvider
        } else {
            null
        }
    } catch (t: Throwable) {
        Log.e(TAG, "RefreshWorker: failed to instantiate $className", t)
        null
    }

    private companion object {
        const val TAG = "rnwidget"
    }
}
