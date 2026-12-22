package com.appsent.widget

import android.content.Context

/**
 * Boots a one-shot Hermes runtime (via JNI, see src/main/cpp) to produce the
 * serialized widget tree (+ declarative refresh policy in a single boot), or
 * invoke a sync/async action.
 *
 * Payloads cross JNI as UTF-8 [ByteArray] (not String) so emoji survive — JNI's
 * jstring conversions use modified UTF-8, which Hermes would misread.
 */
class HermesWidgetHost(
    private val context: Context,
    private val bundleAssetName: String,
    private val widgetName: String? = null,
) : WidgetHost {

    init {
        RnwTextMeasurer.init(context.applicationContext)
        nativeSetDebuggable(ReactWidgetCenterEngine.isDebuggable(context.applicationContext))
    }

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

    override fun renderWithPolicy(
        props: String,
        widthDp: Int,
        heightDp: Int,
        storageJson: String,
        colorScheme: String,
        fontScale: Float,
        family: String?,
        configJson: String?,
        sizes: List<WidgetSizeSpec>,
    ): RenderResult {
        val bundleBytes = bundleBytes()
        val sizeDims = if (sizes.isEmpty()) null else IntArray(sizes.size * 2).also { arr ->
            sizes.forEachIndexed { idx, s ->
                arr[idx * 2] = s.widthDp
                arr[idx * 2 + 1] = s.heightDp
            }
        }
        val sizeFamilies = if (sizes.isEmpty()) null else Array<ByteArray?>(sizes.size) { idx ->
            sizes[idx].family.toByteArray(Charsets.UTF_8)
        }
        val parts = nativeRenderWithPolicyEx(
            bundleBytes,
            props.toByteArray(Charsets.UTF_8),
            widgetName?.toByteArray(Charsets.UTF_8),
            widthDp,
            heightDp,
            storageJson.toByteArray(Charsets.UTF_8),
            colorScheme.toByteArray(Charsets.UTF_8),
            fontScale,
            family?.toByteArray(Charsets.UTF_8),
            configJson?.toByteArray(Charsets.UTF_8),
            sizeDims,
            sizeFamilies,
        )
        return parseRenderResult(parts, sizes.size, colorScheme == "dark")
    }

    override fun invokeAction(
        name: String,
        paramsJson: String,
        storageJson: String,
        deadlineMs: Int,
    ): String {
        val bundleBytes = bundleBytes()
        val out = nativeInvokeAction(
            bundleBytes,
            name.toByteArray(Charsets.UTF_8),
            paramsJson.toByteArray(Charsets.UTF_8),
            storageJson.toByteArray(Charsets.UTF_8),
            deadlineMs,
        )
        return String(out, Charsets.UTF_8)
    }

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

    override fun loadAndRenderWithPolicy(
        props: String,
        widthDp: Int,
        heightDp: Int,
        storageJson: String,
        ctxJson: String,
        colorScheme: String,
        fontScale: Float,
        family: String?,
        configJson: String?,
        sizes: List<WidgetSizeSpec>,
        deadlineMs: Int,
    ): RenderResult {
        val bundleBytes = bundleBytes()
        val sizeDims = if (sizes.isEmpty()) null else IntArray(sizes.size * 2).also { arr ->
            sizes.forEachIndexed { idx, s ->
                arr[idx * 2] = s.widthDp
                arr[idx * 2 + 1] = s.heightDp
            }
        }
        val sizeFamilies = if (sizes.isEmpty()) null else Array<ByteArray?>(sizes.size) { idx ->
            sizes[idx].family.toByteArray(Charsets.UTF_8)
        }
        val parts = nativeLoadAndRenderWithPolicyEx(
            bundleBytes,
            props.toByteArray(Charsets.UTF_8),
            widgetName?.toByteArray(Charsets.UTF_8),
            widthDp,
            heightDp,
            storageJson.toByteArray(Charsets.UTF_8),
            ctxJson.toByteArray(Charsets.UTF_8),
            colorScheme.toByteArray(Charsets.UTF_8),
            fontScale,
            family?.toByteArray(Charsets.UTF_8),
            configJson?.toByteArray(Charsets.UTF_8),
            sizeDims,
            sizeFamilies,
            deadlineMs,
        )
        return parseRenderResult(parts, sizes.size, colorScheme == "dark")
    }

    override fun readPolicy(): String {
        val bundleBytes = bundleBytes()
        val out = nativeReadPolicy(
            bundleBytes,
            widgetName?.toByteArray(Charsets.UTF_8),
        )
        return String(out, Charsets.UTF_8)
    }

    private fun parseRenderResult(parts: Array<ByteArray?>?, count: Int, dark: Boolean): RenderResult {
        if (parts == null || parts.size < 2) {
            return RenderResult(
                treeJson = "[]",
                policyJson = """{"kind":"never"}""",
                ok = false,
                error = "native render returned null",
            )
        }
        val tree = parts[0]?.toString(Charsets.UTF_8) ?: "[]"
        val policy = parts[1]?.toString(Charsets.UTF_8) ?: """{"kind":"never"}"""
        val error = if (parts.size >= 3) parts[2]?.toString(Charsets.UTF_8) else null
        val sizeTrees = if (parts.size > 3) {
            (3 until parts.size).map { idx -> parts[idx]?.toString(Charsets.UTF_8) ?: "[]" }
        } else {
            emptyList()
        }
        return RenderResult(
            treeJson = tree,
            policyJson = policy,
            ok = error == null,
            error = error,
            sizeTrees = sizeTrees.take(count),
            alternateTrees = sizeTrees.drop(count),
            primaryDark = dark,
        )
    }

    /**
     * Resolve the bundle bytes in order:
     *   1. DEV staged dev bundle (`<filesDir>/rnw-dev-v3/<install>/widget.bundle.js`) when debuggable.
     *   2. Embedded Hermes bytecode asset (`widget.hbc`).
     *   3. Embedded JS asset ([bundleAssetName]).
     */
    private fun bundleBytes(): ByteArray {
        if (ReactWidgetCenterEngine.isDebuggable(context)) {
            val dev = ReactWidgetCenterEngine.devBundleFile(context)
            if (dev != null && dev.isFile) {
                return dev.readBytes()
            }
        }
        tryReadAsset(WIDGET_HBC_ASSET)?.let { return it }
        return context.assets.open(bundleAssetName).use { it.readBytes() }
    }

    private fun tryReadAsset(name: String): ByteArray? =
        try {
            context.assets.open(name).use { it.readBytes() }
        } catch (_: java.io.FileNotFoundException) {
            null
        }

    private external fun nativeSetDebuggable(debuggable: Boolean)

    private external fun nativeRender(
        bundle: ByteArray,
        propsJson: ByteArray,
        widgetName: ByteArray?,
        widthDp: Int,
        heightDp: Int,
        storageJson: ByteArray,
    ): ByteArray

    private external fun nativeRenderWithPolicy(
        bundle: ByteArray,
        propsJson: ByteArray,
        widgetName: ByteArray?,
        widthDp: Int,
        heightDp: Int,
        storageJson: ByteArray,
        colorScheme: ByteArray?,
        fontScale: Float,
    ): Array<ByteArray?>

    private external fun nativeRenderWithPolicyEx(
        bundle: ByteArray,
        propsJson: ByteArray,
        widgetName: ByteArray?,
        widthDp: Int,
        heightDp: Int,
        storageJson: ByteArray,
        colorScheme: ByteArray?,
        fontScale: Float,
        family: ByteArray?,
        configJson: ByteArray?,
        sizeDims: IntArray?,
        sizeFamilies: Array<ByteArray?>?,
    ): Array<ByteArray?>

    private external fun nativeReadPolicy(
        bundle: ByteArray,
        widgetName: ByteArray?,
    ): ByteArray

    private external fun nativeInvokeAction(
        bundle: ByteArray,
        name: ByteArray,
        paramsJson: ByteArray,
        storageJson: ByteArray,
        deadlineMs: Int,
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

    private external fun nativeLoadAndRenderWithPolicy(
        bundle: ByteArray,
        propsJson: ByteArray,
        widgetName: ByteArray?,
        widthDp: Int,
        heightDp: Int,
        storageJson: ByteArray,
        ctxJson: ByteArray,
        colorScheme: ByteArray?,
        fontScale: Float,
        deadlineMs: Int,
    ): Array<ByteArray?>

    private external fun nativeLoadAndRenderWithPolicyEx(
        bundle: ByteArray,
        propsJson: ByteArray,
        widgetName: ByteArray?,
        widthDp: Int,
        heightDp: Int,
        storageJson: ByteArray,
        ctxJson: ByteArray,
        colorScheme: ByteArray?,
        fontScale: Float,
        family: ByteArray?,
        configJson: ByteArray?,
        sizeDims: IntArray?,
        sizeFamilies: Array<ByteArray?>?,
        deadlineMs: Int,
    ): Array<ByteArray?>

    companion object {
        const val DEFAULT_DEADLINE_MS = 20_000
        const val WIDGET_HBC_ASSET = "widget.hbc"

        init {
            System.loadLibrary("rnwidget")
        }
    }
}
