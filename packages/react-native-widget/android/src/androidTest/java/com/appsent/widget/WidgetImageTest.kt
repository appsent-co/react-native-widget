package com.appsent.widget

import android.content.ContentProvider
import android.content.ContentResolver
import android.content.ContentValues
import android.content.ContextWrapper
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.drawable.BitmapDrawable
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.widget.FrameLayout
import android.widget.ImageView
import androidx.test.platform.app.InstrumentationRegistry
import com.appsent.widget.model.ElementNode
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File

class WidgetImageTest {
    @Test
    fun contentUriRendersPixelsAfterBoundsOnlyDecode() {
        val app = InstrumentationRegistry.getInstrumentation().targetContext
        val file = File.createTempFile("widget", ".png", app.cacheDir)
        try {
            file.outputStream().use {
                val bitmap = Bitmap.createBitmap(4, 4, Bitmap.Config.ARGB_8888)
                bitmap.eraseColor(Color.MAGENTA)
                bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
            }
            val resolver = ContentResolver.wrap(PngProvider(file))
            val context = object : ContextWrapper(app) {
                override fun getContentResolver() = resolver
            }
            val props = buildJsonObject { put("source", "content://widget.test/image") }
            val image = ElementNode(tag = 1, type = "Image", props = props)
            val views = WidgetRenderer(context).render(listOf(image))
            val root = views.apply(context, FrameLayout(context))
            val drawable = root.requireViewById<ImageView>(R.id.rnw_image).drawable as BitmapDrawable
            assertEquals(Color.MAGENTA, drawable.bitmap.getPixel(0, 0))
        } finally {
            file.delete()
        }
    }

    private class PngProvider(val file: File) : ContentProvider() {
        override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor =
            ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)

        override fun onCreate() = true
        override fun getType(uri: Uri) = "image/png"
        override fun insert(uri: Uri, values: ContentValues?) = null
        override fun delete(uri: Uri, selection: String?, args: Array<out String>?) = 0
        override fun update(uri: Uri, values: ContentValues?, selection: String?, args: Array<out String>?) = 0
        override fun query(
            uri: Uri,
            projection: Array<out String>?,
            selection: String?,
            args: Array<out String>?,
            sortOrder: String?,
        ) = null
    }
}
