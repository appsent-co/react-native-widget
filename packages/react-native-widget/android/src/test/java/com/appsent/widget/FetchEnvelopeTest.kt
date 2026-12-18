package com.appsent.widget

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Test

class FetchEnvelopeTest {
    private fun envelope(body: String) = Response.Builder()
        .request(Request.Builder().url("https://example.org/").build())
        .protocol(Protocol.HTTP_1_1)
        .code(200)
        .message("OK")
        .body(body.toResponseBody())
        .build()
        .use { Json.parseToJsonElement(it.toFetchEnvelope().decodeToString()).jsonObject }

    @Test
    fun limitsUtf8BytesRegardlessOfContentLengthHeader() {
        val limit = "é".repeat(128 * 1024)
        assertEquals(limit, envelope(limit).getValue("body").jsonPrimitive.content)
        assertEquals("response too large", envelope(limit + "!").getValue("error").jsonPrimitive.content)
    }
}
