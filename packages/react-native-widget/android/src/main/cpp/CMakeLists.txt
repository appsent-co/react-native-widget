cmake_minimum_required(VERSION 3.22.1)
project(rnwidget LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

find_package(hermes-engine REQUIRED CONFIG)
find_package(ReactAndroid REQUIRED CONFIG)

# Compile the shared core with the JNI host's STL and prefab dependencies.
set(RNW_HOST_CORE_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../../../../native/host-core)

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
