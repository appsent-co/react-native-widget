package com.appsent.widget

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.util.TypedValue
import android.view.View
import android.widget.FrameLayout
import com.appsent.widget.model.WidgetTree
import java.io.File
import java.io.FileOutputStream

/**
 * Off-screen render of a widget to a PNG, for use as the `android:previewImage`
 * the launcher's picker shows on API < 35 (the picker never runs widget code, so
 * a pre-rendered snapshot is the only way to show the real render there).
 *
 * Renders exactly like [BaseWidgetProvider]: same [HermesWidgetHost] (real Hermes
 * render with the spec's default props), same [WidgetRenderer] → RemoteViews —
 * then, instead of pushing to the launcher, inflates the RemoteViews into a real
 * View, measures+lays it out at the cell size, and draws it onto a Bitmap-backed
 * Canvas. No launcher, no placement; deterministic and scriptable (`adb pull`).
 *
 * A dev/tooling helper — invoke once from a DEBUG entry point to regenerate the
 * committed preview drawables; never wired into a release render path.
 *
 * NOTE: `RemoteViews.apply()` inflates real Views and so must run on a thread with
 * a Looper — call [snapshot] from the MAIN thread.
 */
object WidgetPreviewRenderer {

    /**
     * Render [widgetName]'s tree (with [propsJson] static props) at
     * [cellWidthDp]x[cellHeightDp] and write a PNG to
     * `filesDir/rnw-previews/<fileName>.png`. Returns the file.
     *
     * [propsJson] is the SAME static-props JSON the iOS provider gets as
     * `propsJSON`, so both platforms preview the same default state. Data-driven
     * widgets preview their static placeholder (no network in the picker).
     */
    @androidx.annotation.RequiresApi(31)
    fun snapshot(
        context: Context,
        widgetName: String,
        fileName: String,
        propsJson: String = WidgetHost.EMPTY_PROPS,
        cellWidthDp: Int = 250,
        cellHeightDp: Int = 160,
    ): File {
        // Use the APPLICATION context for inflation/draw, NOT an Activity: an
        // AppCompat Activity installs a LayoutInflater factory that swaps
        // ImageView → AppCompatImageView, which rejects the remotable
        // setImageBitmap (RemoteViews$ActionException) — so an <Image> widget
        // (e.g. the logo) would fail to apply(). The app context has the default
        // inflater (plain widget views), exactly like the launcher's own process.
        val appCtx = context.applicationContext
        val host = HermesWidgetHost(appCtx, "widget.bundle.js", widgetName)
        // Static render with the spec defaults (no ActionContext → inert preview,
        // which is correct: a picker preview is non-interactive).
        val result = host.renderWithPolicy(
            props = propsJson,
            widthDp = cellWidthDp,
            heightDp = cellHeightDp,
            storageJson = WidgetStorage(appCtx).load(),
            colorScheme = BaseWidgetProvider.currentColorScheme(appCtx),
            fontScale = BaseWidgetProvider.currentFontScale(appCtx),
        )
        val remoteViews = WidgetRenderer(appCtx).render(WidgetTree.parse(result.treeJson), action = null)

        val widthPx = dpToPx(appCtx, cellWidthDp)
        val heightPx = dpToPx(appCtx, cellHeightDp)

        // Inflate the RemoteViews into a real View tree, off-screen.
        val container = FrameLayout(appCtx)
        val view: View = remoteViews.apply(appCtx, container)
        container.addView(view)

        // Measure + layout at the exact cell pixel size, then draw to a Bitmap.
        val wSpec = View.MeasureSpec.makeMeasureSpec(widthPx, View.MeasureSpec.EXACTLY)
        val hSpec = View.MeasureSpec.makeMeasureSpec(heightPx, View.MeasureSpec.EXACTLY)
        container.measure(wSpec, hSpec)
        container.layout(0, 0, widthPx, heightPx)

        val bitmap = Bitmap.createBitmap(widthPx, heightPx, Bitmap.Config.ARGB_8888)
        container.draw(Canvas(bitmap))

        val outDir = File(context.filesDir, "rnw-previews").apply { mkdirs() }
        val outFile = File(outDir, "$fileName.png")
        FileOutputStream(outFile).use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        return outFile
    }

    private fun dpToPx(context: Context, dp: Int): Int =
        TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            dp.toFloat(),
            context.resources.displayMetrics,
        ).toInt()
}
