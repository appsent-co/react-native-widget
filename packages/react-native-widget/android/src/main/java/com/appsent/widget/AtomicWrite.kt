package com.appsent.widget

import java.io.File
import java.io.OutputStream
import java.io.IOException

/** Each writer gets its own sibling file so readers only see a complete replacement. */
internal fun File.writeAtomically(bytes: ByteArray) = writeAtomically { it.write(bytes) }

internal fun File.writeAtomically(write: (OutputStream) -> Unit) {
    val directory = requireNotNull(absoluteFile.parentFile)
    directory.mkdirs()
    val temp = File.createTempFile(".rnw-", ".tmp", directory)
    try {
        temp.outputStream().use(write)
        // Android File.renameTo uses rename(2) on the same filesystem, including API 24.
        if (!temp.renameTo(this)) throw IOException("Could not replace $name")
    } finally {
        temp.delete()
    }
}
