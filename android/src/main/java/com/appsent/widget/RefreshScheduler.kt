package com.appsent.widget

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.work.Data
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * Maps a widget's `RefreshPolicy` (read natively via [HermesWidgetHost.readPolicy]
 * -> `__RNW_WIDGET_POLICY`) onto WorkManager requests whose [RefreshWorker]
 * re-triggers `ACTION_APPWIDGET_UPDATE` for the widget's provider.
 *
 * RefreshPolicy shape:
 *   {kind:'never'}                         -> cancel any scheduled work (no refresh)
 *   {kind:'after',    inMs:Number}         -> one OneTimeWorkRequest, delayed inMs
 *   {kind:'periodic', everyMs:Number}      -> a PeriodicWorkRequest every max(everyMs, 15min)
 *   {kind:'atDates',  dates:[epochMs,...]} -> one OneTimeWorkRequest per future date
 *
 * The >=15-minute floor on `periodic` is the OS's hard minimum for
 * `PeriodicWorkRequest` (WorkManager silently clamps anything lower); we clamp
 * explicitly so the cadence is predictable. `updatePeriodMillis` in the widget's
 * `<appwidget-provider>` stays 0 — the platform's own periodic update is coarse
 * (30-min floor, can't be loosened) and would fight this scheduler, so the policy
 * is the single source of cadence.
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

    /**
     * Decode the RefreshPolicy JSON the host returns. Unknown / malformed input
     * (including the host's `{"kind":"never"}` failure default) decodes to
     * [RefreshPolicy.Never], so a bad policy never schedules work and never throws.
     */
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
            else -> RefreshPolicy.Never // "never" or anything unrecognized
        }
    } catch (e: Exception) {
        Log.e(TAG, "bad RefreshPolicy json: $json", e)
        RefreshPolicy.Never
    }

    /**
     * Schedule (or cancel) background refresh for [appWidgetId] of [provider]
     * according to [policy]. Idempotent per widget id: re-scheduling replaces the
     * previous request (KEEP/REPLACE policy below), so a fresh onUpdate doesn't
     * stack duplicate work.
     *
     * Returns the WorkManager unique-work name(s) it enqueued (for logging),
     * empty for [RefreshPolicy.Never].
     */
    fun schedule(
        context: Context,
        provider: ComponentName,
        appWidgetId: Int,
        policy: RefreshPolicy,
    ): List<String> {
        val wm = WorkManager.getInstance(context)
        val base = uniqueName(provider, appWidgetId)

        // Always clear prior work first so policy changes (e.g. periodic -> never)
        // take effect and we never stack stale requests.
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
                    .setInputData(workData(provider, appWidgetId))
                    .build()
                wm.enqueueUniqueWork(base, ExistingWorkPolicy.REPLACE, req)
                Log.i(TAG, "RefreshScheduler: enqueued OneTime '$base' delay=${delay}ms (after)")
                listOf(base)
            }

            is RefreshPolicy.Periodic -> {
                // Clamp to the OS's 15-min floor — WorkManager would clamp anyway,
                // but we do it explicitly so the cadence is predictable + loggable.
                val interval = policy.everyMs.coerceAtLeast(PERIODIC_FLOOR_MS)
                val req = PeriodicWorkRequestBuilder<RefreshWorker>(
                    interval, TimeUnit.MILLISECONDS,
                ).setInputData(workData(provider, appWidgetId)).build()
                wm.enqueueUniquePeriodicWork(base, ExistingPeriodicWorkPolicy.UPDATE, req)
                Log.i(
                    TAG,
                    "RefreshScheduler: enqueued Periodic '$base' every=${interval}ms " +
                        "(requested=${policy.everyMs}ms, floor=${PERIODIC_FLOOR_MS}ms)",
                )
                listOf(base)
            }

            is RefreshPolicy.AtDates -> {
                val now = System.currentTimeMillis()
                val names = mutableListOf<String>()
                policy.dates.filter { it > now }.forEachIndexed { i, epochMs ->
                    val name = "$base#date$i"
                    val req = OneTimeWorkRequestBuilder<RefreshWorker>()
                        .setInitialDelay(epochMs - now, TimeUnit.MILLISECONDS)
                        .setInputData(workData(provider, appWidgetId))
                        .build()
                    wm.enqueueUniqueWork(name, ExistingWorkPolicy.REPLACE, req)
                    names += name
                }
                Log.i(TAG, "RefreshScheduler: enqueued ${names.size} dated OneTime work for '$base'")
                names
            }
        }
    }

    /** Cancel all refresh work for a widget id (e.g. on widget removal). */
    fun cancel(context: Context, provider: ComponentName, appWidgetId: Int) {
        val wm = WorkManager.getInstance(context)
        val base = uniqueName(provider, appWidgetId)
        wm.cancelUniqueWork(base)
        cancelDatedWork(wm, base)
    }

    // --- internals -------------------------------------------------------------

    private fun uniqueName(provider: ComponentName, appWidgetId: Int): String =
        "rnw-refresh:${provider.className}:$appWidgetId"

    // atDates enqueues "$base#date0..N"; cancel a generous range so a shrinking
    // dates[] doesn't leave orphans (WorkManager cancel of an unknown name is a
    // harmless no-op).
    private fun cancelDatedWork(wm: WorkManager, base: String) {
        for (i in 0 until MAX_DATED_WORK) wm.cancelUniqueWork("$base#date$i")
    }

    private fun workData(provider: ComponentName, appWidgetId: Int): Data =
        Data.Builder()
            .putString(KEY_PROVIDER, provider.className)
            .putString(KEY_PACKAGE, provider.packageName)
            .putInt(KEY_WIDGET_ID, appWidgetId)
            .build()

    private const val MAX_DATED_WORK = 32
    const val KEY_PROVIDER = "rnw_provider"
    const val KEY_PACKAGE = "rnw_package"
    const val KEY_WIDGET_ID = "rnw_widget_id"
}

/**
 * The Worker the scheduled refresh triggers: send `ACTION_APPWIDGET_UPDATE` to the
 * widget's provider for the scheduled id, which routes back into
 * [BaseWidgetProvider.onUpdate] -> a fresh render. Runs on a WorkManager
 * background thread, so the Hermes boot the re-render performs is off the main
 * thread.
 */
class RefreshWorker(
    appContext: Context,
    params: WorkerParameters,
) : Worker(appContext, params) {

    override fun doWork(): Result {
        val providerClass = inputData.getString(RefreshScheduler.KEY_PROVIDER)
        val pkg = inputData.getString(RefreshScheduler.KEY_PACKAGE) ?: applicationContext.packageName
        val widgetId = inputData.getInt(RefreshScheduler.KEY_WIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        if (providerClass == null || widgetId == AppWidgetManager.INVALID_APPWIDGET_ID) {
            Log.e(TAG, "RefreshWorker missing provider/widgetId input")
            return Result.failure()
        }
        val component = ComponentName(pkg, providerClass)
        val intent = Intent(AppWidgetManager.ACTION_APPWIDGET_UPDATE)
            .setComponent(component)
            .putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, intArrayOf(widgetId))
        Log.i(TAG, "RefreshWorker: ACTION_APPWIDGET_UPDATE -> $component id=$widgetId")
        applicationContext.sendBroadcast(intent)
        return Result.success()
    }

    private companion object {
        const val TAG = "rnwidget"
    }
}
