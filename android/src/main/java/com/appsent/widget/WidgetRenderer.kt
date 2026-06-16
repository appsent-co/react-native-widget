package com.appsent.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.SystemClock
import android.util.Base64
import android.util.TypedValue
import android.widget.RemoteViews
import com.appsent.widget.model.ElementNode
import com.appsent.widget.model.Frame
import com.appsent.widget.model.TextNode
import com.appsent.widget.model.WidgetNode
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull

/**
 * Translates a serialized widget tree into a [RemoteViews] hierarchy, the only
 * thing the launcher can render.
 *
 * Layout is driven by the JS-side Yoga pass: every node carries a computed
 * [Frame] (dp, relative to its parent). Each container is a FrameLayout, each
 * `Text` a TextView, and every node is placed at its frame via left/top margins
 * + width/height (API 31+ setters). Yoga already folded
 * padding/margin/justify/align/gap into the frames, so the adapter applies only
 * position, size, and visual styles.
 *
 * A `Button` with an `action` prop and a `Link` with a `url` get a
 * `setOnClickPendingIntent`. Wiring requires an [ActionContext] (which widget +
 * which provider); without it the views are built but inert.
 */
class WidgetRenderer(private val context: Context) {
    private val pkg = context.packageName

    fun render(nodes: List<WidgetNode>, action: ActionContext? = null): RemoteViews {
        val root = RemoteViews(pkg, R.layout.rnw_root)
        // Fill the whole cell with the top-level widget's background color so any
        // area the content doesn't cover (the root node sizes to its content via
        // Yoga, which can be shorter than the cell) shows the widget color instead
        // of the launcher wallpaper behind it. iOS parity: WidgetTreeView applies
        // the same `.background(rootBackground)` to the cell.
        rootBackgroundColor(nodes)?.let {
            root.setInt(R.id.rnw_root, "setBackgroundColor", it)
        }
        nodes.forEach { node ->
            val rv = buildNode(node, action)
            applyFrame(rv, node)
            root.addView(R.id.rnw_root, rv)
        }
        return root
    }

    /** The background color of the top-level widget container — used to fill the
     *  whole widget cell so it never shows the launcher wallpaper where the
     *  content stops short. Mirrors iOS `WidgetTreeView.rootBackground`: the first
     *  top-level element node that declares a `backgroundColor`. */
    private fun rootBackgroundColor(nodes: List<WidgetNode>): Int? {
        for (node in nodes) {
            if (node is ElementNode) {
                Style.of(node.props).color("backgroundColor")?.let { return it }
            }
        }
        return null
    }

    private fun buildNode(node: WidgetNode, action: ActionContext?): RemoteViews = when (node) {
        is TextNode -> buildText(node.text, null)
        is ElementNode -> when (node.type) {
            "Text" -> buildText(collectText(node), Style.of(node.props))
            "Timer" -> buildTimer(node)
            "Image" -> buildImage(node)
            else -> buildBox(node, action) // View, Button, Link, unknown
        }
    }

    /**
     * Self-ticking clock leaf -> a [android.widget.Chronometer]. The launcher
     * ticks it every second on its own — no app/Hermes involvement, no widget
     * update, no refresh budget.
     *
     * The Chronometer counts relative to a `base` expressed in
     * [SystemClock.elapsedRealtime] units, so we convert the wall-clock epoch
     * endpoints into that domain:
     *   - `to`   (countdown target): base in the future by (to - now) ms, plus
     *     setChronometerCountDown(true) -> shows the time remaining, ticking to 0.
     *   - `from` (count-up origin): base in the past by (now - from) ms -> shows
     *     the elapsed time, ticking up.
     * setChronometer(base, format, started=true) starts it without the app
     * holding a reference (RemoteViews can't call start()).
     */
    private fun buildTimer(node: ElementNode): RemoteViews {
        val rv = RemoteViews(pkg, R.layout.rnw_timer)
        val style = Style.of(node.props)
        style.color("color")?.let { rv.setTextColor(R.id.rnw_timer, it) }
        style.num("fontSize")?.let {
            rv.setTextViewTextSize(R.id.rnw_timer, TypedValue.COMPLEX_UNIT_SP, it)
        }

        val nowEpoch = System.currentTimeMillis()
        val nowElapsed = SystemClock.elapsedRealtime()
        val to = epochMs(node, "to")
        val from = epochMs(node, "from")

        when {
            to != null -> {
                // Future base, counting down -> remaining time.
                rv.setChronometer(R.id.rnw_timer, nowElapsed + (to - nowEpoch), null, true)
                rv.setChronometerCountDown(R.id.rnw_timer, true)
            }
            from != null -> {
                // Past base, counting up -> elapsed time.
                rv.setChronometer(R.id.rnw_timer, nowElapsed - (nowEpoch - from), null, true)
                rv.setChronometerCountDown(R.id.rnw_timer, false)
            }
            else -> {
                // No endpoint -> a stopped chronometer at "now".
                rv.setChronometer(R.id.rnw_timer, nowElapsed, null, false)
            }
        }
        return rv
    }

    /** Read a numeric epoch-ms prop (`to`/`from`) off a Timer node. */
    private fun epochMs(node: ElementNode, key: String): Long? =
        (node.props[key] as? JsonPrimitive)?.doubleOrNull?.toLong()

    /** Every container is a FrameLayout; children are placed by their frames.
     *  Button/Link additionally get a click PendingIntent. */
    private fun buildBox(node: ElementNode, action: ActionContext?): RemoteViews {
        val rv = RemoteViews(pkg, R.layout.rnw_box)
        val style = Style.of(node.props)
        style.color("backgroundColor")?.let {
            rv.setInt(R.id.rnw_container, "setBackgroundColor", it)
        }
        // Clip the box to a rounded outline. The radius is dp, matching the JS
        // Yoga units.
        style.borderRadius()?.let { radius ->
            rv.setViewOutlinePreferredRadius(
                R.id.rnw_container,
                radius,
                TypedValue.COMPLEX_UNIT_DIP,
            )
        }
        node.children.forEach { child ->
            val childRv = buildNode(child, action)
            applyFrame(childRv, child)
            rv.addView(R.id.rnw_container, childRv)
        }
        if (action != null) wireInteraction(rv, node, action)
        return rv
    }

    private fun buildText(content: String, style: Style?): RemoteViews {
        val rv = RemoteViews(pkg, R.layout.rnw_text)
        rv.setTextViewText(R.id.rnw_text, content)
        if (style != null) {
            style.color("color")?.let { rv.setTextColor(R.id.rnw_text, it) }
            style.num("fontSize")?.let {
                rv.setTextViewTextSize(R.id.rnw_text, TypedValue.COMPLEX_UNIT_SP, it)
            }
        }
        return rv
    }

    /**
     * Image leaf -> an [android.widget.ImageView]. Unlike Text/Timer, an Image
     * is a *measured leaf with an explicit frame*: applyFrame stamps the Yoga
     * width/height onto it (display size = source.width/scale x source.height/scale,
     * or style.width/height), and the bitmap is drawn under the scaleType baked
     * into the chosen layout variant.
     *
     * ScaleType is an enum and NOT remotable, so resizeMode can't be set at
     * runtime via RemoteViews — instead we pick the layout whose ImageView
     * already declares the matching android:scaleType (cover->centerCrop,
     * contain->fitCenter, stretch->fitXY, center->center; default 'cover').
     *
     * Source decoding: props.source is the locked object form
     * `{ uri, width?, height?, scale? }`. Only data URIs
     * ("data:image/...;base64,...") are supported here — we slice off the part
     * after ";base64,", Base64-decode it, and BitmapFactory.decodeByteArray it.
     * Remote/file/content URIs (http/file/content) are OUT OF SCOPE for now and
     * no-op gracefully (an inert, image-less view) — a future addition.
     *
     * Every failure path (missing/empty/non-data uri, bad base64, undecodable
     * bytes) leaves an inert ImageView rather than crashing, exactly like an
     * empty box.
     */
    private fun buildImage(node: ElementNode): RemoteViews {
        val resizeMode = (node.props["resizeMode"] as? JsonPrimitive)?.contentOrNull
        val rv = RemoteViews(pkg, imageLayoutFor(resizeMode))

        // Round the image corners to match buildBox: outline-clip the image id.
        Style.of(node.props).borderRadius()?.let { radius ->
            rv.setViewOutlinePreferredRadius(
                R.id.rnw_image,
                radius,
                TypedValue.COMPLEX_UNIT_DIP,
            )
        }

        decodeImageBitmap(node)?.let { bmp ->
            rv.setImageViewBitmap(R.id.rnw_image, bmp)
        }
        return rv
    }

    /** Map resizeMode -> the layout variant whose ImageView carries the matching
     *  android:scaleType. Unknown/missing -> 'cover' (RN default). */
    private fun imageLayoutFor(resizeMode: String?): Int = when (resizeMode) {
        "contain" -> R.layout.rnw_image_contain
        "stretch" -> R.layout.rnw_image_stretch
        "center" -> R.layout.rnw_image_center
        else -> R.layout.rnw_image // "cover" + default + unknown
    }

    /**
     * Decode the data-URI bitmap off an Image node, or null when the source is
     * absent, not a data URI, or undecodable. Remote/file URIs are skipped here
     * (future addition).
     */
    private fun decodeImageBitmap(node: ElementNode): android.graphics.Bitmap? {
        val source = node.props["source"] as? JsonObject ?: return null
        val uri = (source["uri"] as? JsonPrimitive)?.contentOrNull ?: return null
        if (!uri.startsWith("data:")) return null // http/file/content: future addition

        val marker = ";base64,"
        val idx = uri.indexOf(marker)
        if (idx < 0) return null
        val b64 = uri.substring(idx + marker.length)
        if (b64.isEmpty()) return null

        return try {
            val bytes = Base64.decode(b64, Base64.DEFAULT)
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size) // null if not an image
        } catch (_: IllegalArgumentException) {
            null // malformed base64
        }
    }

    // --- interaction ---------------------------------------------------------

    private fun wireInteraction(rv: RemoteViews, node: ElementNode, action: ActionContext) {
        when (node.type) {
            "Button" -> actionDescriptor(node)?.let { (name, params) ->
                rv.setOnClickPendingIntent(
                    R.id.rnw_container,
                    broadcastIntent(name, params, node.tag, action),
                )
            }
            "Link" -> urlOf(node)?.let { url ->
                rv.setOnClickPendingIntent(
                    R.id.rnw_container,
                    activityIntent(url, node.tag),
                )
            }
        }
    }

    /** Broadcast PendingIntent → the widget's provider → one-shot Hermes runs
     *  the action. Unique `data` Uri so each node's intent is distinct. */
    private fun broadcastIntent(
        name: String,
        params: String,
        tag: Int,
        action: ActionContext,
    ): PendingIntent {
        val intent = Intent(WidgetActions.ACTION).apply {
            component = action.provider
            putExtra(WidgetActions.EXTRA_NAME, name)
            putExtra(WidgetActions.EXTRA_PARAMS, params)
            putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, action.appWidgetId)
            data = Uri.parse("rnw://w/${action.appWidgetId}/a/$tag")
        }
        return PendingIntent.getBroadcast(
            context,
            tag,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    private fun activityIntent(url: String, tag: Int): PendingIntent {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
        return PendingIntent.getActivity(
            context,
            tag,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    /** Pull `{name, params}` out of a Button's serialized `action` prop. */
    private fun actionDescriptor(node: ElementNode): Pair<String, String>? {
        val action = node.props["action"] as? JsonObject ?: return null
        val name = (action["name"] as? JsonPrimitive)?.contentOrNull ?: return null
        val params = action["params"]?.toString() ?: "{}"
        return name to params
    }

    private fun urlOf(node: ElementNode): String? =
        (node.props["url"] as? JsonPrimitive)?.contentOrNull

    // --- layout + styling ----------------------------------------------------

    /**
     * Place [node] at its Yoga frame within the parent FrameLayout: left/top via
     * margins, plus an explicit size for containers. Text leaves keep
     * wrap_content (their frame only fed sibling layout).
     *
     * RemoteViews.MARGIN_* ints are marked obsolete but function on API 31+.
     */
    @Suppress("DEPRECATION")
    private fun applyFrame(rv: RemoteViews, node: WidgetNode) {
        val frame: Frame = node.layout ?: return
        val viewId = rootViewIdOf(node)
        rv.setViewLayoutMargin(viewId, RemoteViews.MARGIN_LEFT, frame.left, TypedValue.COMPLEX_UNIT_DIP)
        rv.setViewLayoutMargin(viewId, RemoteViews.MARGIN_TOP, frame.top, TypedValue.COMPLEX_UNIT_DIP)
        if (!isTextLeaf(node)) {
            rv.setViewLayoutWidth(viewId, frame.width, TypedValue.COMPLEX_UNIT_DIP)
            rv.setViewLayoutHeight(viewId, frame.height, TypedValue.COMPLEX_UNIT_DIP)
        }
    }

    /** A measured leaf: Text (or bare text) and Timer. Like Text, a Timer keeps
     *  wrap_content (its frame only fed sibling layout) so its self-ticking
     *  digits are never clipped by a rough estimate. */
    private fun isTextLeaf(node: WidgetNode): Boolean =
        node is TextNode ||
            (node is ElementNode && (node.type == "Text" || node.type == "Timer"))

    private fun isTimer(node: WidgetNode): Boolean =
        node is ElementNode && node.type == "Timer"

    private fun isImage(node: WidgetNode): Boolean =
        node is ElementNode && node.type == "Image"

    /** The id of a node's outermost view (where layout params live). Image is a
     *  measured leaf but NOT a text leaf — applyFrame stamps its explicit Yoga
     *  width/height onto R.id.rnw_image (it must not stay wrap_content). */
    private fun rootViewIdOf(node: WidgetNode): Int = when {
        isTimer(node) -> R.id.rnw_timer
        isImage(node) -> R.id.rnw_image
        isTextLeaf(node) -> R.id.rnw_text
        else -> R.id.rnw_container
    }

    private fun collectText(node: ElementNode): String = buildString {
        node.children.forEach { child ->
            when (child) {
                is TextNode -> append(child.text)
                is ElementNode -> append(collectText(child)) // nested <Text>
            }
        }
    }
}
