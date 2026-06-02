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

add_library(rnwidget SHARED HermesWidgetHost.cpp)

target_link_libraries(
    rnwidget
    hermes-engine::hermesvm   # libhermesvm.so + makeHermesRuntime + <hermes/*>
    ReactAndroid::jsi         # libjsi.so + <jsi/*>
    ReactAndroid::reactnative # libreactnative.so exports the Yoga C API + <yoga/*>
    log                       # __android_log_print
)
