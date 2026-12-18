package com.appsent.widget

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/**
 * HTTP backend for the widget fetch pump. The C++ host's `__RNW_FETCH` up-calls
 * [start]; OkHttp runs the request on its own dispatcher threads and the callback
 * down-calls [nativeFetchComplete] with the response envelope. This object is the
 * only place a network thread touches Kotlin/JNI.
 *
 * Response envelope JSON (what the JS `fetch` polyfill expects):
 *   { "ok":true, "status":N, "statusText":"..", "headers":{lowercased}, "body":".." }
 *   { "ok":false, "error":".." }
 * Only transport-level failures map to ok:false; a non-2xx is ok:true with the
 * real status (loaders read res.status).
 */
object RnwFetcher {
    init {
        System.loadLibrary("rnwidget")
    }

    // callTimeout bounds the whole call (connect+send+receive) below the pump's
    // deadline so a slow server never outlives the refresh window.
    private val client = OkHttpClient.Builder()
        .callTimeout(6, TimeUnit.SECONDS)
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(6, TimeUnit.SECONDS)
        .build()

    // In-flight calls, keyed FIRST by boot token then by request id, so [cancelAll]
    // only touches its own boot's calls. The per-boot request id resets to 1 each
    // boot, so it is only unique WITHIN a token — the outer token key keeps
    // concurrent boots (multiple widgets / refresh) isolated even when both reuse
    // id=1,2,...
    private val calls = ConcurrentHashMap<Long /*token*/, ConcurrentHashMap<Long /*id*/, Call>>()

    private val json = Json { ignoreUnknownKeys = true; isLenient = true }

    /** Native callback (implemented in HermesWidgetHost.cpp). POD only on the C++
     *  side — never JSI. */
    @JvmStatic
    external fun nativeFetchComplete(token: Long, id: Long, envelope: ByteArray)

    /** Start a request (up-called from C++ `__RNW_FETCH` on the owner thread). */
    @JvmStatic
    fun start(token: Long, id: Long, url: String, optsJson: String) {
        try {
            val opts = runCatching { json.parseToJsonElement(optsJson).jsonObject }
                .getOrDefault(JsonObject(emptyMap()))
            val method = (opts["method"] as? JsonPrimitive)?.contentOrNull ?: "GET"
            val headers = opts["headers"] as? JsonObject
            val bodyStr = (opts["body"] as? JsonPrimitive)?.contentOrNull

            val builder = Request.Builder().url(url)
            headers?.forEach { (k, v) ->
                (v as? JsonPrimitive)?.contentOrNull?.let { builder.addHeader(k, it) }
            }
            val hasBody = bodyStr != null && method != "GET" && method != "HEAD"
            builder.method(method, if (hasBody) bodyStr!!.toRequestBody() else null)

            val call = client.newCall(builder.build())
            // computeIfAbsent so concurrent boots each get their own id->Call map.
            calls.computeIfAbsent(token) { ConcurrentHashMap() }[id] = call
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    calls[token]?.remove(id)
                    nativeFetchComplete(token, id, errorEnvelope(e.message ?: "network error"))
                }

                override fun onResponse(call: Call, response: Response) {
                    calls[token]?.remove(id)
                    val env = response.use {
                        runCatching { it.toFetchEnvelope() }
                            .getOrElse { e -> errorEnvelope(e.message ?: "read error") }
                    }
                    nativeFetchComplete(token, id, env)
                }
            })
        } catch (e: Exception) {
            nativeFetchComplete(token, id, errorEnvelope(e.message ?: "bad request"))
        }
    }

    /** Cancel everything still in flight for this boot (called from C++ teardown).
     *  Token-scoped: cancels only this token's calls, so a concurrent boot's live
     *  requests are untouched. */
    @JvmStatic
    fun cancelAll(token: Long) {
        calls.remove(token)?.values?.forEach { it.cancel() }
    }
}

private const val BODY_CAP_BYTES = 256L * 1024

/** Caller owns the response and closes it after serialization. */
internal fun Response.toFetchEnvelope(): ByteArray {
    val contentType = header("Content-Type").orEmpty()
    if (contentType.isNotEmpty() &&
        !contentType.contains("json", true) &&
        !contentType.contains("text", true)
    ) {
        return errorEnvelope("non-text response ($contentType)")
    }
    val source = body?.source() ?: return errorEnvelope("empty body")
    // request() returns false only at EOF. Keep the cap for chunked and compressed responses.
    if (source.request(BODY_CAP_BYTES + 1)) return errorEnvelope("response too large")
    val bodyText = source.readUtf8()

    val env = buildJsonObject {
        put("ok", true)
        put("status", code)
        put("statusText", message)
        putJsonObject("headers") {
            headers.forEach { (k, v) -> put(k.lowercase(), v) }
        }
        put("body", bodyText)
    }
    return env.toString().toByteArray(Charsets.UTF_8)
}

private fun errorEnvelope(message: String): ByteArray =
    buildJsonObject {
        put("ok", false)
        put("error", message)
    }.toString().toByteArray(Charsets.UTF_8)
