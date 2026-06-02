package com.appsent.widget.model

import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Locks the native-side parse against the exact JSON the JS serializer emits
 * (the `kind` discriminator coexisting with the element `type` field, nested
 * children, default props). Pure JVM — runs via `:widget:testDebugUnitTest`.
 */
class WidgetTreeTest {

    private val sample = """
        [
          {
            "tag": 1,
            "kind": "element",
            "type": "View",
            "props": { "style": { "padding": 16, "flexDirection": "row" } },
            "children": [
              {
                "tag": 2,
                "kind": "element",
                "type": "Text",
                "props": { "style": { "color": "#FFFFFF" } },
                "children": [ { "tag": 3, "kind": "text", "text": "Hi" } ]
              },
              { "tag": 4, "kind": "element", "type": "View", "children": [] }
            ]
          }
        ]
    """.trimIndent()

    @Test
    fun decodesSerializerOutput() {
        val nodes = WidgetTree.parse(sample)

        assertEquals(1, nodes.size)
        val root = nodes[0] as ElementNode
        assertEquals("View", root.type)
        assertEquals(1, root.tag)
        // discriminator "kind" and field "type" coexist
        assertEquals("row", root.props["style"]!!.jsonObject["flexDirection"]!!.jsonPrimitive.content)
        assertEquals(2, root.children.size)

        val text = root.children[0] as ElementNode
        assertEquals("Text", text.type)
        val leaf = text.children[0] as TextNode
        assertEquals("Hi", leaf.text)

        // default props (omitted in JSON) decodes to empty object
        val emptyView = root.children[1] as ElementNode
        assertTrue(emptyView.props.isEmpty())
        assertTrue(emptyView.children.isEmpty())
    }
}
