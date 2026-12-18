package com.appsent.widget

import java.io.File
import java.io.OutputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardCopyOption.REPLACE_EXISTING

/** Each writer gets its own sibling file so readers only see a complete replacement. */
internal fun File.writeAtomically(bytes: ByteArray) = writeAtomically { it.write(bytes) }

internal fun File.writeAtomically(write: (OutputStream) -> Unit) {
    val target = toPath().toAbsolutePath()
    val directory = Files.createDirectories(target.parent)
    val temp = Files.createTempFile(directory, ".rnw-", ".tmp")
    try {
        Files.newOutputStream(temp).use(write)
        Files.move(temp, target, ATOMIC_MOVE, REPLACE_EXISTING)
    } finally {
        Files.deleteIfExists(temp)
    }
}
