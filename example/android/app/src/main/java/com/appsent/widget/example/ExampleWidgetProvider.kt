package com.appsent.widget.example

import android.content.Context
import com.appsent.widget.BaseWidgetProvider
import com.appsent.widget.HermesWidgetHost
import com.appsent.widget.WidgetHost

/**
 * The demo widget. Renders a real React component (example/widget/SampleWidget)
 * by booting Hermes on the JS bundle built by `pnpm build:bundle`. Swapping
 * AssetWidgetHost -> HermesWidgetHost is the only change; WidgetRenderer /
 * BaseWidgetProvider are untouched (the host contract is props-in, tree-out).
 */
class ExampleWidgetProvider : BaseWidgetProvider() {
    override fun createHost(context: Context): WidgetHost =
        HermesWidgetHost(context, "widget.bundle.js")
}
