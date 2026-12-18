package com.appsent.widget

import java.security.MessageDigest

/** Version even the unconfigured key: legacy files may contain configured data. */
internal class SnapshotKeys(instance: String, configJson: String?) {
    private val scope = configJson?.let { json ->
        MessageDigest.getInstance("SHA-256").digest(json.toByteArray())
            .joinToString("") { "%02x".format(it) }
    } ?: "none"

    val primary = "${instance}_v2_$scope"
    fun sized(size: RequestedSize) = "${primary}_${size.widthDp}x${size.heightDp}"
}
