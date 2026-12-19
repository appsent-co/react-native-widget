# Consumer ProGuard / R8 keep rules for @appsent-co/react-native-widget.
# Automatically merged into any consuming Android app's release build.

# ── JNI host + native up-calls (HermesWidgetHost.cpp) ────────────────────────
-keep class com.appsent.widget.HermesWidgetHost {
    native <methods>;
}
-keep class com.appsent.widget.HermesWidgetHost$Companion {
    native <methods>;
}
-keep class com.appsent.widget.RnwFetcher {
    public static void start(long, long, java.lang.String, java.lang.String);
    public static void cancelAll(long);
    public static native void nativeFetchComplete(long, long, byte[]);
}
-keep class com.appsent.widget.RnwTextMeasurer {
    public static float[] measure(java.lang.String, float, java.lang.String, java.lang.String, float, int, float, float, int, float, int);
}

# ── WorkManager workers (instantiated reflectively by WorkManager) ───────────
# Room 2.5 creates WorkManager's database via reflection. In full mode R8
# retains the class name but can strip the no-argument constructor.
-keep class androidx.work.impl.WorkDatabase_Impl { public <init>(); }
# WorkManager also constructs the input merger by its persisted class name.
-keep class androidx.work.OverwritingInputMerger { public <init>(); }

-keep public class * extends androidx.work.ListenableWorker {
    public <init>(android.content.Context, androidx.work.WorkerParameters);
}
-keep class com.appsent.widget.RefreshWorker { *; }

# ── Widget providers & internal action receiver (manifest + reflection) ──────
-keep public class * extends com.appsent.widget.BaseWidgetProvider {
    public <init>();
}
-keep class com.appsent.widget.WidgetActionReceiver { *; }

# ── kotlinx.serialization models (WidgetNode / ElementNode / TextNode / Frame)
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.AnnotationsKt
-keepclassmembers class com.appsent.widget.model.** {
    *** Companion;
}
-keepclasseswithmembers class com.appsent.widget.model.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class com.appsent.widget.model.**$$serializer { *; }
-keepclassmembers class com.appsent.widget.model.** {
    *** write$Self(...);
}

# ── React Native TurboModule / Package ───────────────────────────────────────
-keep class com.appsent.widget.RNWidgetReactPackage { *; }
-keep class com.appsent.widget.ReactWidgetCenterModule {
    @com.facebook.react.bridge.ReactMethod <methods>;
    public <init>(...);
}
