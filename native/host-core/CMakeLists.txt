# Shared, platform-neutral C++ host core: defines the `rnw_host_core` library.
#
# The core depends only on <jsi/jsi.h>, <hermes/hermes.h>, <yoga/Yoga.h> and the
# STL. The consuming build is responsible for providing those headers (and, at
# link time, the jsi / hermes / yoga libraries — the core itself references no
# platform symbols). Header/include locations are intentionally not hardcoded
# here; the parent project (or a toolchain file) supplies them via
# target_include_directories on the consuming target or by setting
# RNWCORE_VENDOR_INCLUDE / RNWCORE_VENDOR_YOGA before add_subdirectory.

cmake_minimum_required(VERSION 3.18)
project(rnw_host_core CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

set(RNW_HOST_CORE_SOURCES
    src/BundleBuffer.cpp
    src/Dispatcher.cpp
    src/Errors.cpp
    src/HostGlobals.cpp
    src/Pump.cpp
    src/Runtime.cpp
    src/YogaLayout.cpp
)

# STATIC by default. Switch to OBJECT (set RNW_HOST_CORE_OBJECT=ON) if the
# consuming build prefers to fold the objects directly into its own .so / binary.
if(RNW_HOST_CORE_OBJECT)
  add_library(rnw_host_core OBJECT ${RNW_HOST_CORE_SOURCES})
else()
  add_library(rnw_host_core STATIC ${RNW_HOST_CORE_SOURCES})
endif()

# Our own include/ (rnwcore/*.h), PUBLIC so consumers inherit it.
target_include_directories(rnw_host_core
    PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/include
)

# The dependency headers (jsi / hermes / yoga). Optional cache vars let a parent
# build (or the standalone compile-check) point at the vendored copies. The
# consuming Android/iOS builds normally inject these through their own targets;
# here they are only added if provided, so this file stays platform-neutral.
if(DEFINED RNWCORE_VENDOR_INCLUDE)
  target_include_directories(rnw_host_core PUBLIC ${RNWCORE_VENDOR_INCLUDE})
endif()
if(DEFINED RNWCORE_VENDOR_YOGA)
  target_include_directories(rnw_host_core PUBLIC ${RNWCORE_VENDOR_YOGA})
endif()
