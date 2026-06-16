// Host function mapping a Yoga node IR to computed Frame[] via the Yoga C API.

#include "rnwcore/Yoga.h"

#include <cstdlib>
#include <string>

namespace rnwcore {

namespace {

struct EdgeName {
  const char* name;
  YGEdge edge;
};

const EdgeName kEdges[] = {
    {"left", YGEdgeLeft},
    {"top", YGEdgeTop},
    {"right", YGEdgeRight},
    {"bottom", YGEdgeBottom},
    {"start", YGEdgeStart},
    {"end", YGEdgeEnd},
    {"horizontal", YGEdgeHorizontal},
    {"vertical", YGEdgeVertical},
    {"all", YGEdgeAll},
};

// Apply a Length (number=point | "<n>%"=percent | "auto") via setter pointers.
void applyLen(jsi::Runtime& rt, const jsi::Object& style, const char* key,
              void (*setPoint)(YGNodeRef, float),
              void (*setPercent)(YGNodeRef, float), void (*setAuto)(YGNodeRef),
              YGNodeRef node) {
  jsi::Value v = style.getProperty(rt, key);
  if (v.isNumber()) {
    setPoint(node, static_cast<float>(v.getNumber()));
  } else if (v.isString()) {
    std::string s = v.getString(rt).utf8(rt);
    if (s == "auto") {
      if (setAuto) setAuto(node);
    } else if (!s.empty() && s.back() == '%') {
      setPercent(node, static_cast<float>(std::atof(s.c_str())));
    }
  }
}

void applyEdges(jsi::Runtime& rt, const jsi::Object& style, const char* key,
                void (*setPoint)(YGNodeRef, YGEdge, float),
                void (*setPercent)(YGNodeRef, YGEdge, float),
                void (*setAuto)(YGNodeRef, YGEdge), YGNodeRef node) {
  jsi::Value ev = style.getProperty(rt, key);
  if (!ev.isObject()) return;
  jsi::Object edges = ev.getObject(rt);
  for (const auto& e : kEdges) {
    jsi::Value v = edges.getProperty(rt, e.name);
    if (v.isNumber()) {
      setPoint(node, e.edge, static_cast<float>(v.getNumber()));
    } else if (v.isString()) {
      std::string s = v.getString(rt).utf8(rt);
      if (s == "auto") {
        if (setAuto) setAuto(node, e.edge);
      } else if (!s.empty() && s.back() == '%') {
        setPercent(node, e.edge, static_cast<float>(std::atof(s.c_str())));
      }
    }
  }
}

void applyYogaStyle(jsi::Runtime& rt, YGNodeRef node, const jsi::Object& style) {
  jsi::Value v;
  v = style.getProperty(rt, "flexDirection");
  if (v.isNumber())
    YGNodeStyleSetFlexDirection(node,
                                static_cast<YGFlexDirection>((int)v.getNumber()));
  v = style.getProperty(rt, "justifyContent");
  if (v.isNumber())
    YGNodeStyleSetJustifyContent(node, static_cast<YGJustify>((int)v.getNumber()));
  v = style.getProperty(rt, "alignItems");
  if (v.isNumber())
    YGNodeStyleSetAlignItems(node, static_cast<YGAlign>((int)v.getNumber()));
  v = style.getProperty(rt, "alignSelf");
  if (v.isNumber())
    YGNodeStyleSetAlignSelf(node, static_cast<YGAlign>((int)v.getNumber()));
  v = style.getProperty(rt, "alignContent");
  if (v.isNumber())
    YGNodeStyleSetAlignContent(node, static_cast<YGAlign>((int)v.getNumber()));
  v = style.getProperty(rt, "flexWrap");
  if (v.isNumber())
    YGNodeStyleSetFlexWrap(node, static_cast<YGWrap>((int)v.getNumber()));
  v = style.getProperty(rt, "positionType");
  if (v.isNumber())
    YGNodeStyleSetPositionType(node,
                               static_cast<YGPositionType>((int)v.getNumber()));
  v = style.getProperty(rt, "display");
  if (v.isNumber())
    YGNodeStyleSetDisplay(node, static_cast<YGDisplay>((int)v.getNumber()));

  v = style.getProperty(rt, "flexGrow");
  if (v.isNumber()) YGNodeStyleSetFlexGrow(node, static_cast<float>(v.getNumber()));
  v = style.getProperty(rt, "flexShrink");
  if (v.isNumber())
    YGNodeStyleSetFlexShrink(node, static_cast<float>(v.getNumber()));
  v = style.getProperty(rt, "aspectRatio");
  if (v.isNumber())
    YGNodeStyleSetAspectRatio(node, static_cast<float>(v.getNumber()));

  applyLen(rt, style, "flexBasis", YGNodeStyleSetFlexBasis,
           YGNodeStyleSetFlexBasisPercent, YGNodeStyleSetFlexBasisAuto, node);
  applyLen(rt, style, "width", YGNodeStyleSetWidth, YGNodeStyleSetWidthPercent,
           YGNodeStyleSetWidthAuto, node);
  applyLen(rt, style, "height", YGNodeStyleSetHeight, YGNodeStyleSetHeightPercent,
           YGNodeStyleSetHeightAuto, node);
  applyLen(rt, style, "minWidth", YGNodeStyleSetMinWidth,
           YGNodeStyleSetMinWidthPercent, nullptr, node);
  applyLen(rt, style, "minHeight", YGNodeStyleSetMinHeight,
           YGNodeStyleSetMinHeightPercent, nullptr, node);
  applyLen(rt, style, "maxWidth", YGNodeStyleSetMaxWidth,
           YGNodeStyleSetMaxWidthPercent, nullptr, node);
  applyLen(rt, style, "maxHeight", YGNodeStyleSetMaxHeight,
           YGNodeStyleSetMaxHeightPercent, nullptr, node);

  applyEdges(rt, style, "margin", YGNodeStyleSetMargin,
             YGNodeStyleSetMarginPercent, YGNodeStyleSetMarginAuto, node);
  applyEdges(rt, style, "padding", YGNodeStyleSetPadding,
             YGNodeStyleSetPaddingPercent, nullptr, node);
  applyEdges(rt, style, "position", YGNodeStyleSetPosition,
             YGNodeStyleSetPositionPercent, YGNodeStyleSetPositionAuto, node);

  jsi::Value gv = style.getProperty(rt, "gap");
  if (gv.isObject()) {
    jsi::Object g = gv.getObject(rt);
    jsi::Value a = g.getProperty(rt, "all");
    if (a.isNumber())
      YGNodeStyleSetGap(node, YGGutterAll, static_cast<float>(a.getNumber()));
    jsi::Value r = g.getProperty(rt, "row");
    if (r.isNumber())
      YGNodeStyleSetGap(node, YGGutterRow, static_cast<float>(r.getNumber()));
    jsi::Value c = g.getProperty(rt, "column");
    if (c.isNumber())
      YGNodeStyleSetGap(node, YGGutterColumn, static_cast<float>(c.getNumber()));
  }
}

float availableSize(jsi::Runtime& rt, const jsi::Value& v) {
  return v.isNumber() ? static_cast<float>(v.getNumber()) : YGUndefined;
}

}  // namespace

void installYogaLayout(jsi::Runtime& rt) {
  auto fn = jsi::Function::createFromHostFunction(
      rt, jsi::PropNameID::forAscii(rt, "__RNW_YOGA_LAYOUT"), 1,
      [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args,
         size_t count) -> jsi::Value {
        if (count < 1 || !args[0].isObject()) return jsi::Array(rt, 0);
        jsi::Object input = args[0].getObject(rt);
        jsi::Array nodes =
            input.getProperty(rt, "nodes").asObject(rt).asArray(rt);
        const size_t n = nodes.size(rt);

        // Own all allocated nodes so they're freed on every exit path: success,
        // the early return below, or a jsi exception thrown while reading the
        // IR. YGNodeFree is non-recursive, so freeing each node exactly once
        // covers orphan nodes without double-freeing inserted children (which
        // YGNodeFreeRecursive on the root would).
        NodeBag bag;
        bag.nodes.resize(n);
        for (size_t i = 0; i < n; i++) bag.nodes[i] = YGNodeNew();
        std::vector<YGNodeRef>& y = bag.nodes;

        for (size_t i = 0; i < n; i++) {
          jsi::Object node = nodes.getValueAtIndex(rt, i).asObject(rt);
          jsi::Object style = node.getProperty(rt, "style").asObject(rt);
          applyYogaStyle(rt, y[i], style);
        }
        for (size_t i = 0; i < n; i++) {
          jsi::Object node = nodes.getValueAtIndex(rt, i).asObject(rt);
          jsi::Value cv = node.getProperty(rt, "children");
          if (!cv.isObject()) continue;
          jsi::Array children = cv.asObject(rt).asArray(rt);
          const size_t c = children.size(rt);
          for (size_t s = 0; s < c; s++) {
            int idx =
                static_cast<int>(children.getValueAtIndex(rt, s).asNumber());
            if (idx >= 0 && static_cast<size_t>(idx) < n) {
              YGNodeInsertChild(y[i], y[idx], s);
            }
          }
        }

        const int root = static_cast<int>(input.getProperty(rt, "root").asNumber());
        // Validate before indexing y[root]: a missing or garbage "root" or an
        // empty node list must not read out of bounds. (The bag frees the nodes.)
        if (n == 0 || root < 0 || static_cast<size_t>(root) >= n) {
          return jsi::Array(rt, 0);
        }
        YGNodeCalculateLayout(
            y[root], availableSize(rt, input.getProperty(rt, "width")),
            availableSize(rt, input.getProperty(rt, "height")), YGDirectionLTR);

        jsi::Array result(rt, n);
        for (size_t i = 0; i < n; i++) {
          jsi::Object f(rt);
          f.setProperty(rt, "left", (double)YGNodeLayoutGetLeft(y[i]));
          f.setProperty(rt, "top", (double)YGNodeLayoutGetTop(y[i]));
          f.setProperty(rt, "width", (double)YGNodeLayoutGetWidth(y[i]));
          f.setProperty(rt, "height", (double)YGNodeLayoutGetHeight(y[i]));
          result.setValueAtIndex(rt, i, f);
        }
        return result;  // ~NodeBag frees every node exactly once.
      });
  rt.global().setProperty(rt, "__RNW_YOGA_LAYOUT", fn);
}

}  // namespace rnwcore
