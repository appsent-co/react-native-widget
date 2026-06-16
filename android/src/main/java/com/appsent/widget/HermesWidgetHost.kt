package com.appsent.widget

import android.content.Context

/**
 * Boots a one-shot Hermes runtime (via JNI, see src/main/cpp) to produce the
 * serialized widget tree. It reads the JS bundle from an app asset, evaluates
 * it, and calls the registered render entry
 * `globalThis.__RNW_WIDGET_RENDER(propsJson, widgetName?)` -> the serialized
 * `SerializedNode[]` JSON.
 *
 * The contract is a plain `String -> String` (props JSON in, tree JSON out), so
 * the JS side stays runtime-independent.
 *
 * [BaseWidgetProvider] calls [render] on a background thread (goAsync), so the
 * Hermes boot here never blocks the main thread.
 *
 * Payloads cross JNI as UTF-8 [ByteArray] (not String) so emoji survive — JNI's
 * jstring conversions use modified UTF-8, which Hermes would misread.
 */
class HermesWidgetHost(
    private val context: Context,
    private val bundleAssetName: String,
    private val widgetName: String? = null,
) : WidgetHost {

    override fun render(props: String, widthDp: Int, heightDp: Int, storageJson: String): String {
        val bundleBytes = bundleBytes()
        val out = nativeRender(
            bundleBytes,
            props.toByteArray(Charsets.UTF_8),
            widgetName?.toByteArray(Charsets.UTF_8),
            widthDp,
            heightDp,
            storageJson.toByteArray(Charsets.UTF_8),
        )
        return String(out, Charsets.UTF_8)
    }

    /**
     * Invoke a named action: boots a one-shot Hermes, evaluates the bundle
     * (re-running `defineAction` registrations), and calls
     * `globalThis.__RNW_ACTIONS.invoke(name, paramsJson)`. Returns the action's
     * result envelope JSON (`{"ok":..,"result"|"error":..}`).
     */
    override fun invokeAction(name: String, paramsJson: String, storageJson: String): String {
        val bundleBytes = bundleBytes()
        val out = nativeInvokeAction(
            bundleBytes,
            name.toByteArray(Charsets.UTF_8),
            paramsJson.toByteArray(Charsets.UTF_8),
            storageJson.toByteArray(Charsets.UTF_8),
        )
        return String(out, Charsets.UTF_8)
    }

    /**
     * Data-driven render: boot one Hermes, run the widget's async `defineLoader`
     * (which may `await fetch(...)`, backed by [RnwFetcher] over OkHttp), then
     * render with the loaded data injected as the `data` prop.
     *
     * Blocks the calling thread up to [deadlineMs] while the native pump waits on
     * the network round-trip — so call this OFF the main thread (a WorkManager
     * Worker / goAsync background thread). On timeout/failure the render falls
     * through to the widget's placeholder. [ctxJson] is the loader context
     * `{ storage, width, height, widget, config }`; [storageJson] is the
     * render-time WidgetStorage snapshot.
     */
    override fun loadAndRender(
        props: String,
        widthDp: Int,
        heightDp: Int,
        storageJson: String,
        ctxJson: String,
        deadlineMs: Int,
    ): String {
        val bundleBytes = bundleBytes()
        val out = nativeLoadAndRender(
            bundleBytes,
            props.toByteArray(Charsets.UTF_8),
            widgetName?.toByteArray(Charsets.UTF_8),
            widthDp,
            heightDp,
            storageJson.toByteArray(Charsets.UTF_8),
            ctxJson.toByteArray(Charsets.UTF_8),
            deadlineMs,
        )
        return String(out, Charsets.UTF_8)
    }

    /**
     * Read this widget's declarative refresh policy: boot a one-shot Hermes and
     * call `globalThis.__RNW_WIDGET_POLICY(widgetName)`, returning the
     * `RefreshPolicy` JSON string (`{"kind":"never"}` |
     * `{"kind":"after","inMs":N}` | `{"kind":"periodic","everyMs":N}` |
     * `{"kind":"atDates","dates":[...]}`). Never throws: on any failure the native
     * core returns `{"kind":"never"}`, so [RefreshScheduler] simply schedules
     * nothing. Boots Hermes, so call off the main thread (the provider's goAsync
     * background thread). [RefreshScheduler.decode] parses this.
     */
    override fun readPolicy(): String {
        val bundleBytes = bundleBytes()
        val out = nativeReadPolicy(
            bundleBytes,
            widgetName?.toByteArray(Charsets.UTF_8),
        )
        return String(out, Charsets.UTF_8)
    }

    /**
     * Resolve the bundle bytes for every entry point above, in this order:
     *
     *   1. DEV staged dev bundle — in a DEBUG (debuggable) build, if a staged dev
     *      bundle exists at the shared dev path ([ReactWidgetCenterEngine.devBundleFile],
     *      `<filesDir>/rnw-dev/widget.bundle.js`), its raw bytes are used so hot
     *      reload picks up the latest bundle everywhere (render / loadAndRender /
     *      invokeAction / readPolicy). The staged bytes may be `.js` SOURCE (default)
     *      or Hermes BYTECODE (the opt-in dev-bytecode path) — the native core
     *      auto-detects which from the file magic, so this path is agnostic.
     *   2. Embedded bytecode asset [WIDGET_HBC_ASSET] (`widget.hbc`) — preferred
     *      when present (smaller, no compile step at boot), matching iOS, which
     *      prefers `widget.hbc` over `widget.bundle.js` via `bundleURL`.
     *   3. Embedded [bundleAssetName] (`widget.bundle.js`, the `.js` source) — the
     *      final fallback, byte-identical to the previous inline read, kept as a
     *      deliberate safety net when the `.hbc` is absent.
     *
     * The DEBUG gate ([ReactWidgetCenterEngine.isDebuggable]) is the IDENTICAL
     * check used by the write side ([ReactWidgetCenterEngine.stageDevBundle]) — a
     * release build can neither write nor read the staged file. The dev file and
     * the `.js` asset are plain source while the `.hbc` is precompiled bytecode:
     * full Hermes (hermes-android) compiles source directly and the native core
     * auto-detects bytecode vs source from the file magic, so all three Just Work
     * with no extra step.
     */
    private fun bundleBytes(): ByteArray {
        if (ReactWidgetCenterEngine.isDebuggable(context)) {
            val dev = ReactWidgetCenterEngine.devBundleFile(context)
            if (dev.exists()) {
                return dev.readBytes()
            }
        }
        tryReadAsset(WIDGET_HBC_ASSET)?.let { return it }
        return context.assets.open(bundleAssetName).use { it.readBytes() }
    }

    /**
     * Read an embedded asset's bytes, or null if the asset does not exist.
     * AssetManager.open throws [java.io.FileNotFoundException] (an [IOException])
     * when the asset is missing — caught here so a missing optional asset (e.g.
     * `widget.hbc`) falls through gracefully; other exceptions propagate.
     */
    private fun tryReadAsset(name: String): ByteArray? =
        try {
            context.assets.open(name).use { it.readBytes() }
        } catch (e: java.io.FileNotFoundException) {
            null
        }

    private external fun nativeRender(
        bundle: ByteArray,
        propsJson: ByteArray,
        widgetName: ByteArray?,
        widthDp: Int,
        heightDp: Int,
        storageJson: ByteArray,
    ): ByteArray

    private external fun nativeReadPolicy(
        bundle: ByteArray,
        widgetName: ByteArray?,
    ): ByteArray

    private external fun nativeInvokeAction(
        bundle: ByteArray,
        name: ByteArray,
        paramsJson: ByteArray,
        storageJson: ByteArray,
    ): ByteArray

    private external fun nativeLoadAndRender(
        bundle: ByteArray,
        propsJson: ByteArray,
        widgetName: ByteArray?,
        widthDp: Int,
        heightDp: Int,
        storageJson: ByteArray,
        ctxJson: ByteArray,
        deadlineMs: Int,
    ): ByteArray

    companion object {
        /** Whole-pump deadline: bounds the network wait so a slow loader can't
         *  outlive the refresh. Android has no jetsam wall, so it's generous. */
        const val DEFAULT_DEADLINE_MS = 20_000

        /** Embedded Hermes bytecode asset, preferred over [bundleAssetName] (the
         *  `.js` source) when present. The build precompiles the bundle to this
         *  with react-native's version-matched hermesc. */
        const val WIDGET_HBC_ASSET = "widget.hbc"

        init {
            System.loadLibrary("rnwidget")
        }
    }
}
