# Phase 1b — Hermes JNI host. Builds librnwidget.so: a thin JNI layer that boots
# a one-shot Hermes runtime in the app process, evaluates the JS bundle, and
# calls __RNW_WIDGET_RENDER(propsJson) -> serialized tree JSON.
#
# Hermes + JSI come from prefab, reusing the libraries an RN app already ships
# (the widget runs in the app process — memory: "Android has no 30MB wall").
#   - com.facebook.hermes:hermes-android -> prefab pkg "hermes-engine",
#       module "hermesvm" (libhermesvm.so) + <hermes/*> headers.
#   - com.facebook.react:react-android  -> prefab pkg "ReactAndroid",
#       module "jsi" (libjsi.so) + <jsi/*> headers. (hermes.h #includes <jsi/jsi.h>.)
# libhermesvm.so NEEDs libjsi.so + libfbjni.so; those resolve at runtime from the
# packaged AARs (we don't call fbjni, so no link/find_package against it).

cmake_minimum_required(VERSION 3.22.1)
project(rnwidget LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

find_package(hermes-engine REQUIRED CONFIG)
find_package(ReactAndroid REQUIRED CONFIG)

# Phase 1b — adopt the shared, platform-neutral C++ core (native/host-core).
# Rather than add_subdirectory (which would compile the core at its own
# CMAKE_CXX_STANDARD 20 with its own target flags), we fold the adopted core
# sources DIRECTLY into librnwidget.so. This guarantees they build with the
# SAME STL (c++_shared, from -DANDROID_STL) and the SAME C++ standard (17) as
# the host, and inherit the host's prefab include dirs (jsi / yoga) below — so
# there is no second target / ABI seam.
#
# We adopt ONLY the pieces the Android host now calls into:
#   * YogaLayout.cpp  — the HARDENED rnwcore::installYogaLayout (bounds guard +
#     NodeBag RAII; replaces Android's inline installer + its OOB/leak bugs).
#   * Errors.cpp      — rnwcore::jsonEscape / errorCardJson / actionErrorJson +
#     FetchEnvelope::toJson / errorJson (the canonical fetch-envelope writer the
#     OkHttpHttp transport's error paths now use; Phase 1h).
#   * HostGlobals.cpp — rnwcore::installConsole / installScheduling (Phase 1d) +
#     rnwcore::installFetch (Phase 1h: the __RNW_FETCH host fn over the injected
#     HttpClient seam). Android SWITCHES from its evaluateJavaScript source-string
#     bootstraps to the iOS JSI mechanism (the canonical, lean-VM-safe path);
#     console routes through the AndroidLogger seam in HermesWidgetHost.cpp.
#   * BundleBuffer.cpp — rnwcore::bufferFromBytes / mmapFile (Phase 1e). Android
#     calls bufferFromBytes in boot (replacing the inline
#     make_shared<jsi::StringBuffer>); mmapFile is portable POSIX and compiled in
#     but UNUSED on Android (the bundle still crosses JNI as a byte[]).
#   * Runtime.cpp — rnwcore::RuntimeCradle::boot (Phase 1f/1h). The SYNCHRONOUS
#     render + invoke paths AND (Phase 1h) the async LOAD path boot through the
#     cradle (makeHermesRuntime + VmConfig{} defaults + the installers + eval +
#     drain). The load path passes http + loadState so boot installs __RNW_FETCH
#     and ~RuntimeCradle runs the ordered teardown. Runtime.cpp #includes
#     <hermes/hermes.h> for the config builders + makeHermesRuntime, from the
#     hermes-engine prefab linked below.
#   * Pump.cpp — rnwcore::settlePass / pumpLoad / extractLoadData (Phase 1h: the
#     async load pump the LOAD path drives). Adopted now that Android's inline
#     Mailbox/LoadState/pump are DELETED in favor of the shared core (the Android
#     mirror of iOS Phase 1g). The token/JNIEnv routing lives in the OkHttpHttp
#     transport + the process-global g_table in HermesWidgetHost.cpp, NOT here.
set(RNW_HOST_CORE_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../../../../native/host-core)

#   * Dispatcher.cpp — rnwcore::Dispatcher::render / invokeAction / loadAndRender
#     (Phase 1i, FINAL host-core step). The three per-entry orchestration cores
#     (build deps -> RuntimeCradle::boot -> call the __RNW_* global -> drain ->
#     marshal result / error card) lifted out of the inline JNI entry points; the
#     Android host now only marshals byte[]<->std::string + owns the OkHttpHttp
#     transport + g_table token routing.
add_library(rnwidget SHARED
    HermesWidgetHost.cpp
    ${RNW_HOST_CORE_DIR}/src/YogaLayout.cpp
    ${RNW_HOST_CORE_DIR}/src/Errors.cpp
    ${RNW_HOST_CORE_DIR}/src/HostGlobals.cpp
    ${RNW_HOST_CORE_DIR}/src/BundleBuffer.cpp
    ${RNW_HOST_CORE_DIR}/src/Runtime.cpp
    ${RNW_HOST_CORE_DIR}/src/Pump.cpp
    ${RNW_HOST_CORE_DIR}/src/Dispatcher.cpp
)

# rnwcore's public headers (rnwcore/Yoga.h, rnwcore/Errors.h, ...). The core's
# dependency headers (<jsi/jsi.h>, <yoga/Yoga.h>) come transitively from the
# prefab link libs below.
target_include_directories(rnwidget PRIVATE ${RNW_HOST_CORE_DIR}/include)

target_link_libraries(
    rnwidget
    hermes-engine::hermesvm   # libhermesvm.so + makeHermesRuntime + <hermes/*>
    ReactAndroid::jsi         # libjsi.so + <jsi/*>
    ReactAndroid::reactnative # libreactnative.so exports the Yoga C API + <yoga/*>
    log                       # __android_log_print
)
