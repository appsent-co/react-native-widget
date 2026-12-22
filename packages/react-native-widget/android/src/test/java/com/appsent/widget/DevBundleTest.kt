package com.appsent.widget

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class DevBundleTest {
    @get:Rule val temp = TemporaryFolder()

    @Test
    fun onlyCurrentInstallCanReadItsStagedBundle() {
        fun staged(update: Long) = ReactWidgetCenterEngine.devBundleFile(temp.root, update)
        File(temp.root, "rnw-dev-v2/widget.bundle.js").writeAtomically("legacy".toByteArray())
        assertNull(staged(0))
        assertFalse(staged(100)!!.exists())
        staged(100)!!.writeAtomically("old".toByteArray())
        assertEquals("old", staged(100)!!.readText())
        assertFalse(staged(200)!!.exists())
        staged(200)!!.writeAtomically("current".toByteArray())
        assertEquals("current", staged(200)!!.readText())
    }
}
