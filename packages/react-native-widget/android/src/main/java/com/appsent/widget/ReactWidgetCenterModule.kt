package com.appsent.widget

import android.util.Log
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.module.annotations.ReactModule
import com.facebook.react.bridge.Promise
import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/**
 * React Native TurboModule wrapper that lets a host app push state to widgets.
 * It is the native counterpart of the codegen spec `NativeReactWidgetCenter.ts`
 * declared in a consumer app and is exposed through TurboModule interop. It is a
 * thin delegate over the plain-Kotlin [ReactWidgetCenterEngine], which holds all
 * the real logic (write the shared store + trigger the reload) so it stays
 * testable without a React runtime and shared with non-RN hosts.
 *
 * Named "ReactWidgetCenter" to match the JS client. The JS↔native contract is
 * plain JSON strings, so the method signatures here are `(String?, String)`.
 *
 * The mutators hop to a background executor because [WidgetStorage] blocks on
 * DataStore I/O and these are called from the JS thread. A single-thread executor
 * (ordered, last-writer-wins) is sufficient since the edits are cheap.
 * `getWidgetState` is the only synchronous read.
 */
@ReactModule(name = ReactWidgetCenterModule.NAME)
class ReactWidgetCenterModule(
    reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {

    private val io = Executors.newSingleThreadExecutor { r ->
        Thread(r, "rnw-widget-center").apply { isDaemon = true }
    }

    override fun getName(): String = NAME

    /** setWidgetState(widgetId, stateJson): replace the blob + reload. */
    @ReactMethod
    fun setWidgetState(widgetId: String?, stateJson: String) {
        io.execute {
            try {
                ReactWidgetCenterEngine.setWidgetState(reactApplicationContext, widgetId, stateJson)
            } catch (t: Throwable) {
                Log.e(TAG, "setWidgetState failed", t)
            }
        }
    }

    /** mergeWidgetState(widgetId, patchJson): shallow-merge top-level keys + reload. */
    @ReactMethod
    fun mergeWidgetState(widgetId: String?, patchJson: String) {
        io.execute {
            try {
                ReactWidgetCenterEngine.mergeWidgetState(reactApplicationContext, widgetId, patchJson)
            } catch (t: Throwable) {
                Log.e(TAG, "mergeWidgetState failed", t)
            }
        }
    }

    /**
     * getWidgetState(widgetId): synchronous read of the persisted blob as a JSON
     * string. Declared blocking so the JS `getWidgetState` returns a value. Runs
     * on the calling JS thread; DataStore reads are fast.
     */
    @ReactMethod(isBlockingSynchronousMethod = true)
    fun getWidgetState(widgetId: String?): String =
        try {
            ReactWidgetCenterEngine.getWidgetState(reactApplicationContext, widgetId)
        } catch (t: Throwable) {
            Log.e(TAG, "getWidgetState failed", t)
            "{}"
        }

    /** reloadWidget(widgetId): re-render without mutating state. */
    @ReactMethod
    fun reloadWidget(widgetId: String?) {
        io.execute {
            try {
                ReactWidgetCenterEngine.reloadWidget(reactApplicationContext, widgetId)
            } catch (t: Throwable) {
                Log.e(TAG, "reloadWidget failed", t)
            }
        }
    }

    /**
     * stageDevBundle(widgetId, bundleJs): DEV-only hot reload. Writes the raw JS
     * source to the shared dev path so the next render evaluates it; does NOT
     * reload (JS pairs it with reloadWidget()). A hard no-op in release builds —
     * the engine gates on the app's FLAG_DEBUGGABLE. Hops to the executor like the
     * other mutators because it touches the filesystem.
     */
    @ReactMethod
    fun stageDevBundle(widgetId: String?, bundleJs: String) {
        io.execute {
            try {
                ReactWidgetCenterEngine.stageDevBundle(reactApplicationContext, bundleJs, widgetId)
            } catch (t: Throwable) {
                Log.e(TAG, "stageDevBundle failed", t)
            }
        }
    }

    /**
     * stageDevBundleBytecode(widgetId, bytecodeBase64): DEV-only hot reload, opt-in
     * bytecode path. Decodes the base64 Hermes bytecode and writes it to the shared
     * dev path; does NOT reload (JS pairs it with reloadWidget()). A hard no-op in
     * release. Hops to the executor like the other mutators (filesystem write).
     */
    @ReactMethod
    fun stageDevBundleBytecode(widgetId: String?, bytecodeBase64: String) {
        io.execute {
            try {
                ReactWidgetCenterEngine.stageDevBundleBytecode(reactApplicationContext, bytecodeBase64, widgetId)
            } catch (t: Throwable) {
                Log.e(TAG, "stageDevBundleBytecode failed", t)
            }
        }
    }

    /**
     * publishWidgetPreviews(): push a real default-props preview into the
     * launcher's widget picker for every registered provider (API 35+; a clean
     * no-op below). Hops to the background executor — it boots Hermes per provider
     * — and is OS rate-limited (~2 calls/hour), so the app calls it once after
     * init, not per render.
     */
    @ReactMethod
    fun publishWidgetPreviews() {
        io.execute {
            try {
                WidgetPreviewPublisher.publishAll(reactApplicationContext)
            } catch (t: Throwable) {
                Log.e(TAG, "publishWidgetPreviews failed", t)
            }
        }
    }

    private var observer: Job? = null
    private var listeners = 0

    @ReactMethod
    @Synchronized
    fun addListener(eventName: String) {
        if (eventName != "RNWidgetStorageChanged" || ++listeners != 1) return
        val context = reactApplicationContext
        observer = CoroutineScope(Dispatchers.IO).launch {
            try {
                WidgetStorage(context).observe {
                    if (context.hasActiveReactInstance()) context.emitDeviceEvent("RNWidgetStorageChanged")
                }
            } catch (e: java.util.concurrent.CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.e(TAG, "Widget storage observer failed", e)
            }
        }
    }

    @ReactMethod
    @Synchronized
    fun removeListeners(count: Double) {
        listeners = (listeners - count.toInt()).coerceAtLeast(0)
        if (listeners == 0) {
            observer?.cancel()
            observer = null
        }
    }

    private fun runIO(promise: Promise, work: () -> Any?) {
        io.execute {
            try {
                promise.resolve(work())
            } catch (e: Exception) {
                promise.reject("E_WIDGET_STORAGE", e)
            }
        }
    }

    @ReactMethod
    fun compareAndRemoveWidgetState(key: String, expectedJson: String, promise: Promise) =
        runIO(promise) {
            val removed = WidgetStorage(reactApplicationContext).compareAndRemove(key, expectedJson)
            if (removed) ReactWidgetCenterEngine.reloadWidget(reactApplicationContext, null)
            removed
        }

    @ReactMethod
    fun mergeWidgetStateAsync(widgetId: String?, patchJson: String, promise: Promise) =
        runIO(promise) {
            ReactWidgetCenterEngine.mergeWidgetState(reactApplicationContext, widgetId, patchJson)
            null
        }

    @ReactMethod
    fun saveWidgetAsset(name: String, sourceUri: String, promise: Promise) =
        runIO(promise) {
            WidgetAssets.save(reactApplicationContext, name, sourceUri)
            null
        }

    @ReactMethod
    fun getWidgetAsset(name: String, promise: Promise) =
        runIO(promise) {
            WidgetAssets.resolve(reactApplicationContext, name)?.let { android.net.Uri.fromFile(it).toString() }
        }

    @ReactMethod
    fun removeWidgetAsset(name: String, promise: Promise) =
        runIO(promise) {
            WidgetAssets.remove(reactApplicationContext, name)
            null
        }

    override fun invalidate() {
        removeListeners(Int.MAX_VALUE.toDouble())
        io.shutdown()
        super.invalidate()
    }

    companion object {
        const val NAME = "ReactWidgetCenter"
        private const val TAG = "rnwidget"
    }
}
