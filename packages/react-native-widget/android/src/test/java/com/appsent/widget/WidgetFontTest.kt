package com.appsent.widget

import org.junit.Assert.assertEquals
import org.junit.Test

class WidgetFontTest {
    @Test
    fun namedAndNumericWeightsUseConsistentFamilies() {
        val weights = mapOf(
            WidgetFont.THIN to listOf("ultralight", "thin", "100", "200"),
            WidgetFont.LIGHT to listOf("light", "201", "300"),
            WidgetFont.REGULAR to listOf(null, "regular", "normal", "unknown", "301", "400", "499"),
            WidgetFont.MEDIUM to listOf("medium", "500", "599"),
            WidgetFont.BOLD to listOf(" SemiBold ", "bold", "600", "700", "799"),
            WidgetFont.BLACK to listOf("heavy", "black", "800", "900"),
        )
        for ((font, aliases) in weights) {
            for (weight in aliases) assertEquals(weight, font, WidgetFont.forWeight(weight))
        }
    }
}
