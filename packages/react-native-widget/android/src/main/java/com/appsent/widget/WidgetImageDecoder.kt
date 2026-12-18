package com.appsent.widget

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Base64
import android.util.Log
import com.appsent.widget.model.ElementNode
import com.appsent.widget.model.Frame
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import java.io.File
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.sqrt

/** One decoder per RemoteViews tree. Nested images share the same Binder budget. */
internal class WidgetImageDecoder(
    private val context: Context,
    private var remainingBitmapBudgetBytes: Int,
) {
    fun decode(node: ElementNode): Bitmap? {
        if (remainingBitmapBudgetBytes < MIN_BITMAP_BUDGET_BYTES) return null
        val rawSource = node.props["source"]
        val uri = when (rawSource) {
            is JsonObject -> (rawSource["uri"] as? JsonPrimitive)?.contentOrNull?.trim()
            is JsonPrimitive -> rawSource.contentOrNull?.trim()
            else -> null
        } ?: return null
        if (uri.isEmpty()) return null

        val (reqW, reqH) = targetImagePixels(node.layout)

        val decoded = try {
            when {
                uri.startsWith("data:") -> {
                    val bytes = dataUriBytes(uri) ?: return null
                    decodeSampled(reqW, reqH) { BitmapFactory.decodeByteArray(bytes, 0, bytes.size, it) }
                }
                uri.startsWith("file://") -> {
                    val file = validatedSandboxFile(Uri.parse(uri).path ?: return null) ?: return null
                    decodeSampled(reqW, reqH) { BitmapFactory.decodeFile(file.path, it) }
                }
                uri.startsWith("content://") -> {
                    val parsed = Uri.parse(uri)
                    decodeSampled(reqW, reqH) { options ->
                        val input = context.contentResolver.openInputStream(parsed) ?: return null
                        input.use { BitmapFactory.decodeStream(it, null, options) }
                    }
                }
                else -> null
            }
        } catch (e: Exception) {
            Log.w(TAG, "Failed to decode widget image", e)
            return null
        } catch (e: OutOfMemoryError) {
            Log.w(TAG, "Insufficient memory to decode widget image", e)
            return null
        }
        return decoded?.let { enforceBitmapBudget(it) }
    }

    private fun targetImagePixels(frame: Frame?): Pair<Int, Int> {
        val density = context.resources.displayMetrics.density.coerceAtLeast(1f)
        fun pixels(dp: Float?): Int {
            if (dp == null || dp <= 0f || dp.isNaN()) return DEFAULT_IMAGE_DIM_PX
            return ceil(dp * density).toInt().coerceIn(1, MAX_BITMAP_DIM_PX)
        }
        return pixels(frame?.width) to pixels(frame?.height)
    }

    private fun dataUriBytes(uri: String): ByteArray? {
        val marker = ";base64,"
        val index = uri.indexOf(marker)
        if (index < 0) return null
        val start = index + marker.length
        // Check the encoded length before allocating either the substring or decoded bytes.
        if (uri.length - start !in 1..(MAX_IMAGE_FILE_BYTES * 4 / 3 + 4)) return null
        return Base64.decode(uri.substring(start), Base64.DEFAULT).takeIf { it.size <= MAX_IMAGE_FILE_BYTES }
    }

    /** The first decode returns null even on success. Inspect its dimensions, then reopen for pixels. */
    private inline fun decodeSampled(
        reqW: Int,
        reqH: Int,
        decode: (BitmapFactory.Options) -> Bitmap?,
    ): Bitmap? {
        val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        decode(options)
        if (options.outWidth <= 0 || options.outHeight <= 0) return null
        options.inJustDecodeBounds = false
        options.inSampleSize = calculateInSampleSize(options.outWidth, options.outHeight, reqW, reqH)
        options.inPreferredConfig = Bitmap.Config.ARGB_8888
        return decode(options)
    }

    /** Ensure a `file://` path resolves inside one of this app's sandbox
     *  directories (preventing path traversal) and stays under [MAX_IMAGE_FILE_BYTES]. */
    private fun validatedSandboxFile(path: String): File? {
        val canonical = try {
            File(path).canonicalFile
        } catch (_: Throwable) {
            return null
        }
        if (!canonical.isFile || canonical.length() <= 0L || canonical.length() > MAX_IMAGE_FILE_BYTES) {
            return null
        }
        val app = context.applicationContext
        val allowedRoots = listOfNotNull(
            app.filesDir,
            app.cacheDir,
            app.noBackupFilesDir,
            app.codeCacheDir,
            app.getExternalFilesDir(null),
            app.externalCacheDir,
        ).mapNotNull { dir ->
            runCatching { dir.canonicalPath }.getOrNull()
        }
        return canonical.takeIf { file -> allowedRoots.any { file.toPath().startsWith(it) } }
    }

    private fun calculateInSampleSize(srcW: Int, srcH: Int, reqW: Int, reqH: Int): Int {
        var sample = 1
        while ((srcW / (sample * 2)) >= reqW && (srcH / (sample * 2)) >= reqH) {
            sample *= 2
        }
        // Also ensure initial decode cannot explode past MAX_BITMAP_DIM_PX even
        // for extreme aspect ratios.
        while ((srcW / sample) > MAX_BITMAP_DIM_PX * 2 || (srcH / sample) > MAX_BITMAP_DIM_PX * 2) {
            sample *= 2
        }
        return max(1, sample)
    }

    /**
     * Fit [bmp] inside [remainingBitmapBudgetBytes] so the combined RemoteViews
     * Binder transaction stays well below Android's 1 MB `TransactionTooLargeException`
     * ceiling, decrementing the budget for subsequent images in this tree.
     */
    private fun enforceBitmapBudget(bmp: Bitmap): Bitmap? {
        val bytes = bmp.allocationByteCount
        if (bytes <= remainingBitmapBudgetBytes) {
            remainingBitmapBudgetBytes -= bytes
            return bmp
        }
        if (remainingBitmapBudgetBytes < MIN_BITMAP_BUDGET_BYTES) {
            bmp.recycle()
            return null
        }
        val ratio = sqrt(remainingBitmapBudgetBytes.toDouble() / bytes.toDouble())
        var scaledW = max(1, (bmp.width * ratio).toInt())
        var scaledH = max(1, (bmp.height * ratio).toInt())
        // Guard extreme aspect ratios where clamping one axis to 1 could leave
        // the other axis over budget.
        val maxPixels = (remainingBitmapBudgetBytes / 4).coerceAtLeast(1)
        if (scaledW.toLong() * scaledH.toLong() > maxPixels.toLong()) {
            if (scaledW >= scaledH) {
                scaledW = max(1, maxPixels / scaledH)
            } else {
                scaledH = max(1, maxPixels / scaledW)
            }
        }
        val scaled = try {
            Bitmap.createScaledBitmap(bmp, scaledW, scaledH, true)
        } catch (_: Throwable) {
            null
        }
        if (scaled !== bmp) bmp.recycle()
        if (scaled == null) return null
        val scaledBytes = scaled.allocationByteCount
        if (scaledBytes > remainingBitmapBudgetBytes) {
            scaled.recycle()
            return null
        }
        remainingBitmapBudgetBytes -= scaledBytes
        return scaled
    }

    private companion object {
        private const val TAG = "rnwidget"
        private const val MIN_BITMAP_BUDGET_BYTES = 4 * 1024
        private const val MAX_BITMAP_DIM_PX = 512
        private const val DEFAULT_IMAGE_DIM_PX = 256
        private const val MAX_IMAGE_FILE_BYTES = 10 * 1024 * 1024
    }
}
