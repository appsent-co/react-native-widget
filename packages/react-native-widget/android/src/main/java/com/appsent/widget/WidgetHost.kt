package com.appsent.widget

import android.content.Context

/** One requested responsive size variant (`OPTION_APPWIDGET_SIZES`) with its
 *  canonical cross-platform family (`"systemSmall"`, `"systemMedium"`, `"systemLarge"`). */
data class WidgetSizeSpec(
    val widthDp: Int,
    val heightDp: Int,
    val family: String,
)

/**
 * Structured result of a single-boot render (+ policy read), eliminating the
 * second Hermes boot previously required to read `runtime.getPolicy` and
 * surfacing error status for last-known-good (LKG) fallback + error hooks.
 * When responsive multi-size rendering is requested, [sizeTrees] holds one
 * serialized tree JSON per requested [WidgetSizeSpec] in matching order.
 */
data class RenderResult(
    val treeJson: String,
    val policyJson: String = """{"kind":"never"}""",
    val ok: Boolean = true,
    val error: String? = null,
    val sizeTrees: List<String> = emptyList(),
    val alternateTrees: List<String> = emptyList(),
    val primaryDark: Boolean = false,
)

/**
 * Produces the serialized widget tree (the JS `SerializedNode[]` JSON) for a
 * given set of props.
 */
interface WidgetHost {
    fun render(props: String, widthDp: Int, heightDp: Int, storageJson: String): String

    /** Single-boot render + RefreshPolicy read, threading appearance, text
     *  scaling, family, per-instance config, and optional responsive sizes
     *  into JS + native layout. */
    fun renderWithPolicy(
        props: String,
        widthDp: Int,
        heightDp: Int,
        storageJson: String,
        colorScheme: String = "light",
        fontScale: Float = 1f,
        family: String? = null,
        configJson: String? = null,
        sizes: List<WidgetSizeSpec> = emptyList(),
    ): RenderResult = RenderResult(
        treeJson = render(props, widthDp, heightDp, storageJson),
        policyJson = readPolicy(),
        ok = true,
        error = null,
    )

    fun loadAndRender(
        props: String,
        widthDp: Int,
        heightDp: Int,
        storageJson: String,
        ctxJson: String,
        deadlineMs: Int = 20_000,
    ): String = render(props, widthDp, heightDp, storageJson)

    /** Single-boot load + render + RefreshPolicy read, threading `colorScheme`,
     *  `fontScale`, `family`, `configJson`, and optional responsive `sizes`
     *  (running the loader ONCE and laying out all size variants in the same
     *  Hermes boot). Call OFF the main thread (inside [RefreshWorker]). */
    fun loadAndRenderWithPolicy(
        props: String,
        widthDp: Int,
        heightDp: Int,
        storageJson: String,
        ctxJson: String,
        colorScheme: String = "light",
        fontScale: Float = 1f,
        family: String? = null,
        configJson: String? = null,
        sizes: List<WidgetSizeSpec> = emptyList(),
        deadlineMs: Int = 20_000,
    ): RenderResult = RenderResult(
        treeJson = loadAndRender(props, widthDp, heightDp, storageJson, ctxJson, deadlineMs),
        policyJson = readPolicy(),
        ok = true,
        error = null,
    )

    /** Run a named action (sync or async `await fetch()`) with the WidgetStorage
     *  snapshot, returning `{ok, result|error, state?}` JSON. */
    fun invokeAction(
        name: String,
        paramsJson: String,
        storageJson: String,
        deadlineMs: Int = DEFAULT_ACTION_DEADLINE_MS,
    ): String = """{"ok":false,"error":"this host cannot run actions"}"""

    fun readPolicy(): String = """{"kind":"never"}"""

    companion object {
        const val EMPTY_PROPS = "{}"
        const val DEFAULT_ACTION_DEADLINE_MS = 8_000
    }
}

/** Reads the serialized tree from an app asset (static/test host). */
class AssetWidgetHost(
    private val context: Context,
    private val assetName: String,
) : WidgetHost {
    override fun render(props: String, widthDp: Int, heightDp: Int, storageJson: String): String =
        context.assets.open(assetName).bufferedReader().use { it.readText() }
}
