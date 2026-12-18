#!/usr/bin/env bash
# Standalone compile check for the platform-neutral host core.
#
# Compiles every native/host-core/src/*.cpp to an object file with clang++,
# using only the vendored jsi / hermes / yoga headers plus our own include/.
# This verifies the core is self-contained C++ with no dependency on RN / JNI /
# ObjC. It does not link: the core references no platform symbols, and the
# consuming Android/iOS builds provide the jsi / hermes / yoga libraries at
# their link step.
#
# Run:  bash native/host-core/compile-check.sh
# Exit: 0 iff all sources compile with 0 errors.

set -u

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PKG_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
REPO_ROOT="$(cd "$PKG_ROOT/../.." && pwd)"
CORE_INCLUDE="$SCRIPT_DIR/include"
VENDOR_INCLUDE="${RNWCORE_VENDOR_INCLUDE:-$REPO_ROOT/native/vendor/include}"   # jsi/jsi.h, hermes/*
VENDOR_YOGA="$PKG_ROOT/native/vendor/yoga"                                      # yoga/Yoga.h (C API)
SRC_DIR="$SCRIPT_DIR/src"
OBJ_DIR="$(mktemp -d /tmp/rnwcore-objs.XXXXXX)"
trap 'rm -rf "$OBJ_DIR"' EXIT

# Compile to object files (-c) into a temp dir so this is a true codegen check,
# not just -fsyntax-only.
CXX="${CXX:-clang++}"
CXXFLAGS=(
  -std=c++20
  -c
  -Wall
  -I "$CORE_INCLUDE"
  -I "$VENDOR_INCLUDE"
  -I "$VENDOR_YOGA"
)

echo "compiler: $($CXX --version | head -1)"
echo "core include : $CORE_INCLUDE"
echo "vendor jsi/hermes: $VENDOR_INCLUDE"
echo "vendor yoga  : $VENDOR_YOGA"
echo "obj out dir  : $OBJ_DIR"
echo

status=0
for f in "$SRC_DIR"/*.cpp; do
  base="$(basename "$f" .cpp)"
  out="$OBJ_DIR/$base.o"
  echo "==> compiling $base.cpp"
  if "$CXX" "${CXXFLAGS[@]}" "$f" -o "$out"; then
    echo "    OK  -> $out"
  else
    echo "    FAILED"
    status=1
  fi
done

echo
if [ "$status" -eq 0 ]; then
  echo "RESULT: all sources compiled with 0 errors."
else
  echo "RESULT: one or more sources FAILED to compile."
fi
exit "$status"
