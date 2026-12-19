package com.appsent.widget

import android.content.Context
import android.net.Uri
import java.io.File
import java.io.InputStream
import java.nio.file.Files

/** App-private files shared with providers. Only stable names travel in snapshots. */
object WidgetAssets {
    internal const val PREFIX = "widget-asset://"
    private val validName = Regex("[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}")

    internal fun target(files: File, name: String): File {
        require(validName.matches(name)) { "Invalid widget asset name" }
        val directory = File(files, "rnw-assets")
        val file = File(directory, name)
        require(!isLink(directory) && !isLink(file))
        return file
    }

    private fun isLink(file: File): Boolean {
        if (android.os.Build.VERSION.SDK_INT >= 26) return Files.isSymbolicLink(file.toPath())
        return File(file.parentFile!!.canonicalFile, file.name) != file.canonicalFile
    }

    fun resolve(context: Context, name: String): File? =
        target(context.filesDir, name).takeIf { it.isFile }

    fun remove(context: Context, name: String) {
        val file = target(context.filesDir, name)
        if (!file.delete() && file.exists()) throw java.io.IOException("Could not remove $name")
    }

    fun save(context: Context, name: String, source: String) {
        val file = target(context.filesDir, name)
        val uri = Uri.parse(source)
        val input = when (uri.scheme) {
            "content" -> requireNotNull(context.contentResolver.openInputStream(uri))
            "file" -> {
                require(uri.authority.isNullOrEmpty())
                val local = File(requireNotNull(uri.path)).canonicalFile
                require(local.isFile && inSandbox(context, local)) { "Expected an app-local file" }
                local.inputStream()
            }
            else -> throw IllegalArgumentException("Expected a file:// or content:// URI")
        }
        input.use { copy(it, file) }
    }

    internal fun inSandbox(app: Context, canonical: File): Boolean = listOfNotNull(
        app.filesDir, app.cacheDir, app.noBackupFilesDir, app.codeCacheDir,
        app.getExternalFilesDir(null), app.externalCacheDir,
    ).any { root -> canonical.path.startsWith(root.canonicalPath + File.separator) }

    internal fun copy(input: InputStream, file: File, limit: Long = 50L * 1024 * 1024) {
        file.writeAtomically { output ->
            val bytes = ByteArray(64 * 1024)
            var total = 0L
            while (true) {
                val count = input.read(bytes)
                if (count < 0) break
                total += count
                require(total <= limit) { "Widget asset too large" }
                output.write(bytes, 0, count)
            }
            require(total > 0) { "Empty widget asset" }
        }
    }
}
