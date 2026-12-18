package com.appsent.widget

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.nio.file.Files

class WidgetAssetsTest {
    @get:Rule val temp = TemporaryFolder()

    @Test fun managedAssetsRejectInvalidNamesAndLinks() {
        listOf("", ".", "../test", "nested/foo", "a%2Fb", "a\nb", "a".repeat(129)).forEach {
            assertThrows(IllegalArgumentException::class.java) { WidgetAssets.target(temp.root, it) }
        }
        val asset = WidgetAssets.target(temp.root, "logo.v2.png")
        asset.parentFile!!.mkdirs()
        Files.createSymbolicLink(asset.toPath(), temp.newFile().toPath())
        assertThrows(IllegalArgumentException::class.java) { WidgetAssets.target(temp.root, asset.name) }
    }

    @Test fun streamingReplacementPreservesOriginalOnFailure() {
        val file = WidgetAssets.target(temp.root, "avatar.jpg")
        WidgetAssets.copy("first".byteInputStream(), file)
        for (invalid in listOf("", "a".repeat(65537))) {
            assertThrows(IllegalArgumentException::class.java) {
                WidgetAssets.copy(invalid.byteInputStream(), file, 65536)
            }
            assertEquals("first", file.readText())
            assertEquals(listOf(file), file.parentFile!!.listFiles()!!.toList())
        }
        WidgetAssets.copy("second".byteInputStream(), file)
        assertEquals("second", file.readText())
    }
}
