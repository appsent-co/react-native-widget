package com.appsent.widget

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException

class AtomicWriteTest {
    @get:Rule val temp = TemporaryFolder()

    @Test
    fun createsDirectoriesAndReplacesExistingFile() {
        val file = File(temp.root, "rnw-lkg/widget.json")
        file.writeAtomically("old snapshot".toByteArray())
        file.writeAtomically("new".toByteArray())
        assertEquals("new", file.readText())
        assertEquals(listOf(file), file.parentFile!!.listFiles()!!.toList())
    }

    @Test
    fun failedReplacementCleansUpTheTemporaryFile() {
        val directory = temp.newFolder("target")
        assertThrows(IOException::class.java) { directory.writeAtomically(byteArrayOf(1)) }
        assertEquals(listOf(directory), temp.root.listFiles()!!.toList())
    }
}
