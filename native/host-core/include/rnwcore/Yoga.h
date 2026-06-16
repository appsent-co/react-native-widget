// Yoga layout host-fn entry and NodeBag RAII helper.

#pragma once

#include <vector>

#include <jsi/jsi.h>
#include <yoga/Yoga.h>

namespace rnwcore {

namespace jsi = facebook::jsi;

// Owns all allocated Yoga nodes so they are freed on every exit path: success,
// an early-return bounds guard, or a jsi exception thrown while reading the IR.
// YGNodeFree is non-recursive, so freeing each node exactly once covers orphan
// nodes without double-freeing inserted children; do not use YGNodeFreeRecursive
// on just the root.
struct NodeBag {
  std::vector<YGNodeRef> nodes;
  ~NodeBag() {
    for (YGNodeRef node : nodes)
      if (node) YGNodeFree(node);
  }
};

// Install globalThis.__RNW_YOGA_LAYOUT(ir) -> Frame[]. The JS layout pass builds
// a neutral "Yoga IR" and calls this to compute frames; the IR -> Yoga C API
// mapping mirrors test/yogaExecutorNode.mjs so on-device layout matches the test.
void installYogaLayout(jsi::Runtime& rt);

}  // namespace rnwcore
