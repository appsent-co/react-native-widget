package com.appsent.widget

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

/**
 * The ReactPackage a consuming RN app registers so the [ReactWidgetCenterModule]
 * native module is available on the JS side. A host app adds this in its
 * `ReactNativeHost`'s `getPackages()`:
 *
 *     override fun getPackages() = PackageList(this).packages.apply {
 *         add(RNWidgetReactPackage())
 *     }
 *
 * Extends [BaseReactPackage] so it works on both the old and new architectures.
 * It exposes only the [ReactWidgetCenterModule] TurboModule; this library ships
 * no view managers (widgets render natively in their own process, not as RN
 * views), so [getReactModuleInfoProvider] lists just the one module.
 */
class RNWidgetReactPackage : BaseReactPackage() {

    override fun getModule(
        name: String,
        reactContext: ReactApplicationContext,
    ): NativeModule? = when (name) {
        ReactWidgetCenterModule.NAME -> ReactWidgetCenterModule(reactContext)
        else -> null
    }

    override fun getReactModuleInfoProvider(): ReactModuleInfoProvider = ReactModuleInfoProvider {
        mapOf(
            ReactWidgetCenterModule.NAME to ReactModuleInfo(
                /* name = */ ReactWidgetCenterModule.NAME,
                /* className = */ ReactWidgetCenterModule::class.java.name,
                /* canOverrideExistingModule = */ false,
                /* needsEagerInit = */ false,
                /* isCxxModule = */ false,
                // ReactWidgetCenterModule extends ReactContextBaseJavaModule (a
                // legacy module — there is no in-repo codegen pipeline), so it is
                // NOT a real TurboModule. On the New Architecture the TurboModule
                // INTEROP layer bridges it, and TurboModuleRegistry.get() finds it.
                // Marking it `true` makes RN try to create a codegen TurboModule
                // with no native binding → "Unable to create module ReactWidgetCenter".
                /* isTurboModule = */ false,
            ),
        )
    }
}
