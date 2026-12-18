package com.appsent.widget

import android.content.Context
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * Serialized background executors replacing unbounded `Thread.start()` calls:
 *   - [actionExecutor]: strict FIFO single-threaded queue for widget action
 *     taps so rapid taps never race on WidgetStorage or spawn unbounded VMs.
 *   - [renderExecutor]: strict FIFO single-threaded queue for fast static
 *     widget renders triggered from `onUpdate` / `onAppWidgetOptionsChanged`.
 *     (Data-driven `loadAndRender` work runs in [RefreshWorker] instead.)
 */
internal object WidgetExecutors {
    val actionExecutor: ExecutorService = Executors.newSingleThreadExecutor { r ->
        Thread(r, "rnw-action").apply { isDaemon = true }
    }

    val renderExecutor: ExecutorService = Executors.newSingleThreadExecutor { r ->
        Thread(r, "rnw-render").apply { isDaemon = true }
    }
}

/**
 * Global error hook for production widget render failures (JS throw,
 * unregistered widget, native error, etc.). Consumers using generated
 * `Rnw*WidgetProvider` subclasses can register one callback in
 * `Application.onCreate()` to forward errors to Sentry / Crashlytics / etc.
 */
object WidgetErrorHandler {
    @Volatile
    var onRenderError: ((context: Context, widgetName: String?, error: String) -> Unit)? = null
}
