package com.appsent.widget

import android.content.Context

/**
 * Boots a one-shot Hermes runtime (via JNI, see src/main/cpp) to produce the
 * serialized widget tree, replacing [AssetWidgetHost]'s static JSON. It reads
 * the JS bundle from an app asset, evaluates it, and calls the registered
 * render entry `globalThis.__RNW_WIDGET_RENDER(propsJson, widgetName?)` -> the
 * serialized `SerializedNode[]` JSON.
 *
 * The contract is a plain `String -> String` (props JSON in, tree JSON out), so
 * the JS side stays runtime-independent and this host drops in with zero
 * changes to [WidgetRenderer] / [BaseWidgetProvider].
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
        val bundleBytes = context.assets.open(bundleAssetName).use { it.readBytes() }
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
     * Invoke a named action (Phase 2): boots a one-shot Hermes, evaluates the
     * bundle (re-running `defineAction` registrations), and calls
     * `globalThis.__RNW_ACTIONS.invoke(name, paramsJson)`. Returns the action's
     * result envelope JSON (`{"ok":..,"result"|"error":..}`).
     */
    override fun invokeAction(name: String, paramsJson: String, storageJson: String): String {
        val bundleBytes = context.assets.open(bundleAssetName).use { it.readBytes() }
        val out = nativeInvokeAction(
            bundleBytes,
            name.toByteArray(Charsets.UTF_8),
            paramsJson.toByteArray(Charsets.UTF_8),
            storageJson.toByteArray(Charsets.UTF_8),
        )
        return String(out, Charsets.UTF_8)
    }

    private external fun nativeRender(
        bundle: ByteArray,
        propsJson: ByteArray,
        widgetName: ByteArray?,
        widthDp: Int,
        heightDp: Int,
        storageJson: ByteArray,
    ): ByteArray

    private external fun nativeInvokeAction(
        bundle: ByteArray,
        name: ByteArray,
        paramsJson: ByteArray,
        storageJson: ByteArray,
    ): ByteArray

    companion object {
        init {
            System.loadLibrary("rnwidget")
        }
    }
}
