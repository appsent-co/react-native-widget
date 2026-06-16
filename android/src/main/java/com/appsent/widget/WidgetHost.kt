package com.appsent.widget

import android.content.Context

/**
 * Produces the serialized widget tree (the JS `SerializedNode[]` JSON) for a
 * given set of props. This is the seam between "where the tree comes from" and
 * "how it's drawn". Two implementations:
 *
 *  - [AssetWidgetHost] (Phase 1a, now): reads a static JSON asset. Lets us build
 *    and run the whole Android pipe before Hermes exists.
 *  - HermesWidgetHost (Phase 1b): boots a one-shot Hermes in the app process,
 *    runs the JS bundle's render entry, and returns its serialized output.
 *
 * [BaseWidgetProvider] invokes this on a background thread (via goAsync), so a
 * host that boots a JS runtime here won't block the main thread / trigger an ANR.
 */
interface WidgetHost {
    /**
     * Produce the serialized tree for [props], laid out for a widget cell of
     * [widthDp] x [heightDp] (Yoga needs the available size), with [storageJson]
     * as the WidgetStorage snapshot components read.
     */
    fun render(props: String, widthDp: Int, heightDp: Int, storageJson: String): String

    /** Data-driven render: run the widget's async loader (which may `await
     *  fetch(...)`), then render with the loaded data injected as the `data`
     *  prop. Hosts without a JS runtime fall back to a plain [render]. Blocks on
     *  the network up to [deadlineMs], so call OFF the main thread. The default
     *  deadline mirrors HermesWidgetHost.DEFAULT_DEADLINE_MS (20s). */
    fun loadAndRender(
        props: String,
        widthDp: Int,
        heightDp: Int,
        storageJson: String,
        ctxJson: String,
        deadlineMs: Int = 20_000,
    ): String = render(props, widthDp, heightDp, storageJson)

    /** Run a named action (Phase 2/3) with the WidgetStorage snapshot, returning
     *  the result envelope JSON (`{"ok":..,"result"|"error":..,"state"?:..}` —
     *  `state` is the mutated storage to persist). Hosts without a JS runtime
     *  report a failure. */
    fun invokeAction(name: String, paramsJson: String, storageJson: String): String =
        """{"ok":false,"error":"this host cannot run actions"}"""

    /** Read this widget's declarative refresh policy (axis A) as a `RefreshPolicy`
     *  JSON string (see [RefreshScheduler]). Hosts without a JS runtime have no
     *  policy to read and return the conservative `{"kind":"never"}` default, so
     *  the scheduler does nothing. The Hermes host overrides this to call
     *  `__RNW_WIDGET_POLICY`. */
    fun readPolicy(): String = """{"kind":"never"}"""

    companion object {
        const val EMPTY_PROPS = "{}"
    }
}

/** Reads the serialized tree from an app asset. Ignores cell size + storage —
 *  the static asset already carries whatever layout it was authored with. No JS
 *  runtime, so [invokeAction] uses the interface default (failure). */
class AssetWidgetHost(
    private val context: Context,
    private val assetName: String,
) : WidgetHost {
    override fun render(props: String, widthDp: Int, heightDp: Int, storageJson: String): String =
        context.assets.open(assetName).bufferedReader().use { it.readText() }
}
