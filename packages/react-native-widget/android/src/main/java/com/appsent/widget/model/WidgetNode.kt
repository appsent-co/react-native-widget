package com.appsent.widget.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject

/**
 * The native mirror of the JS `SerializedNode` contract (see src/types.ts).
 * Parsed from the plain-JSON snapshot the renderer produces. The discriminator
 * is `"kind"` (NOT kotlinx's default `"type"`, which collides with our element
 * `type` field).
 */
@Serializable
sealed interface WidgetNode {
    val tag: Int

    /** Yoga-computed frame (dp), relative to the parent. Attached by the JS
     *  layout pass; null if the layout engine didn't run. */
    val layout: Frame?
}

/** A computed layout box in dp, relative to the parent (mirrors src/layout Frame). */
@Serializable
data class Frame(
    val left: Float = 0f,
    val top: Float = 0f,
    val width: Float = 0f,
    val height: Float = 0f,
)

@Serializable
@SerialName("element")
data class ElementNode(
    override val tag: Int,
    val type: String,
    val props: JsonObject = JsonObject(emptyMap()),
    val children: List<WidgetNode> = emptyList(),
    override val layout: Frame? = null,
) : WidgetNode

@Serializable
@SerialName("text")
data class TextNode(
    override val tag: Int,
    val text: String,
    override val layout: Frame? = null,
) : WidgetNode

/** Parses the top-level `SerializedNode[]` snapshot. */
object WidgetTree {
    private val json = Json {
        classDiscriminator = "kind"
        ignoreUnknownKeys = true
    }

    fun parse(serialized: String): List<WidgetNode> =
        json.decodeFromString(ListSerializer(WidgetNode.serializer()), serialized)
}
