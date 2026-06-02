package com.appsent.widget.example

import android.app.Activity
import android.os.Bundle
import android.util.Log
import com.appsent.widget.HermesWidgetHost
import com.appsent.widget.WidgetRenderer
import com.appsent.widget.WidgetStorage
import com.appsent.widget.model.WidgetTree

/** Host app shell — a widget needs an installed app. Add the widget from the
 *  launcher's widget picker.
 *
 *  On launch it also runs a one-shot dev smoke: boot Hermes on the bundle and
 *  log the rendered tree (tag `RNWidgetSmoke`). This exercises the full
 *  JNI -> Hermes -> __RNW_WIDGET_RENDER -> JSON path on-device without needing
 *  to place a widget. The emoji in props confirms UTF-8 survives the ByteArray
 *  round-trip across JNI. */
class MainActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        runRenderSmoke()
    }

    private fun runRenderSmoke() {
        val appContext = applicationContext
        Thread {
            try {
                val host = HermesWidgetHost(appContext, "widget.bundle.js")
                // Render reflects persisted WidgetStorage (the count survives taps
                // simulated via `adb am broadcast`). Greeting is config; count is state.
                val storage = WidgetStorage(appContext).load()
                Log.i(TAG, "storage = $storage")
                val json = host.render("{\"greeting\":\"On-device 👋\"}", 300, 200, storage)
                Log.i(TAG, "rendered tree: $json")
                val nodes = WidgetTree.parse(json)
                Log.i(TAG, "native parse OK — ${nodes.size} root node(s)")
                // Exercise the full adapter (FrameLayout placement by Yoga frames)
                // so RemoteViews construction is verified end-to-end. Visual
                // display still needs a home-screen widget.
                WidgetRenderer(appContext).render(nodes)
                Log.i(TAG, "RemoteViews built OK")
                // Exercise the action path: increment over the loaded storage.
                val actionResult = host.invokeAction("increment", "{\"amount\":7}", storage)
                Log.i(TAG, "invokeAction result: $actionResult")
            } catch (t: Throwable) {
                Log.e(TAG, "smoke failed", t)
            }
        }.start()
    }

    private companion object {
        const val TAG = "RNWidgetSmoke"
    }
}
