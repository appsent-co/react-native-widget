// Yoga layout host-fn entry and NodeBag RAII helper.

#pragma once

#include <memory>
#include <vector>

#include <jsi/jsi.h>
#include <yoga/Yoga.h>

#include "rnwcore/PlatformHost.h"  // TextMeasurer / TextMeasureRequest

namespace rnwcore {

namespace jsi = facebook::jsi;

// Context stored on a Yoga leaf node via YGNodeSetContext when native text
// measurement is active. Owned by NodeBag so its address remains stable for
// the entire YGNodeCalculateLayout call and is freed on every exit path.
struct TextMeasureContext {
  TextMeasurer* measurer = nullptr;
  TextMeasureRequest request;
};

// Owns all allocated Yoga nodes (and any per-node TextMeasureContext) so they
// are freed on every exit path: success, an early-return bounds guard, or a jsi
// exception thrown while reading the IR. YGNodeFree is non-recursive, so
// freeing each node exactly once covers orphan nodes without double-freeing
// inserted children; do not use YGNodeFreeRecursive on just the root.
struct NodeBag {
  std::vector<YGNodeRef> nodes;
  std::vector<std::unique_ptr<TextMeasureContext>> measureContexts;
  ~NodeBag() {
    for (YGNodeRef node : nodes)
      if (node) YGNodeFree(node);
  }
};

// Install globalThis.__RNWidget.host.layout(ir) -> Frame[]. When `textMeasurer` is
// non-null, also sets `globalThis.__RNWidget.host.supportsTextMeasurement = true` and attaches
// `YGNodeSetMeasureFunc` on every leaf node carrying `textMeasure`, delegating
// to CoreText (iOS) or StaticLayout (Android).
void installYogaLayout(jsi::Runtime& rt, TextMeasurer* textMeasurer = nullptr);

}  // namespace rnwcore
