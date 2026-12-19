package com.appsent.widget

import org.junit.Assert.*
import org.junit.Test

class AppearanceTreesTest {
    private val day = """[{"kind":"text","tag":1,"text":"Day"}]"""
    private val night = """[{"kind":"text","tag":1,"text":"Night"}]"""

    @Test fun pairedSnapshotsRoundTripAndReadLegacyArrays() {
        val pair = AppearanceTrees(day, night).decode()!!
        val cached = AppearanceTrees.fromSnapshot(pair.snapshot)!!
        assertEquals(pair.light, cached.light)
        assertEquals(pair.dark, cached.dark)
        assertNotEquals(cached.light, cached.dark)
        assertEquals(day, AppearanceTrees(day, day).decode()!!.snapshot)
        assertEquals(pair.light, AppearanceTrees.fromSnapshot(day)!!.light)
    }

    @Test fun familyRequiresEnoughSpaceInBothAxes() {
        assertEquals("systemSmall", familyForSizeDp(172, 344))
        assertEquals("systemMedium", familyForSizeDp(360, 224))
        assertEquals("systemMedium", familyForSizeDp(280, 289))
        assertEquals("systemLarge", familyForSizeDp(280, 290))
    }

    @Test fun malformedTreesAreIgnored() {
        assertNull(AppearanceTrees.fromSnapshot("{"))
        assertNull(AppearanceTrees(day, "broken").decode())
        assertNull(AppearanceTrees.fromSnapshot("[]"))
    }
}
