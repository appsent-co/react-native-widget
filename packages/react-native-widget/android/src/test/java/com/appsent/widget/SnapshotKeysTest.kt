package com.appsent.widget

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SnapshotKeysTest {
    @Test fun isolatesConfigurationsAndSkipsLegacyFiles() {
        val instance = "weather_7"
        val configs = listOf(null, """{"city":"Paris"}""", """{"city":"Lyon"}""")
        val keys = configs.map { SnapshotKeys(instance, it).primary }
        assertEquals(configs.size, keys.toSet().size)
        assertEquals(keys, configs.map { SnapshotKeys(instance, it).primary })
        assertTrue(keys.all { it.startsWith("${instance}_v2_") })
    }
}
