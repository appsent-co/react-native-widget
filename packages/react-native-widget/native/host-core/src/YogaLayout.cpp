// Host function mapping a Yoga node IR to computed Frame[] via the Yoga C API.

#include "rnwcore/Yoga.h"
#include "rnwcore/HostGlobals.h"

#include <cmath>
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
  if (v.isNumber()) {
    // The JS wire format starts at FlexStart. Newer Yoga inserts Auto before it.
    constexpr YGJustify values[] = {
        YGJustifyFlexStart, YGJustifyCenter, YGJustifyFlexEnd,
        YGJustifySpaceBetween, YGJustifySpaceAround, YGJustifySpaceEvenly};
    const double index = v.getNumber();
    if (index >= 0 && index < sizeof(values) / sizeof(values[0])) {
      YGNodeStyleSetJustifyContent(node, values[static_cast<size_t>(index)]);
    }
  }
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

float availableSize(const jsi::Value& v) {
  return v.isNumber() ? static_cast<float>(v.getNumber()) : YGUndefined;
}

MeasureMode toMeasureMode(YGMeasureMode mode) {
  switch (mode) {
    case YGMeasureModeExactly:
      return MeasureMode::Exactly;
    case YGMeasureModeAtMost:
      return MeasureMode::AtMost;
    case YGMeasureModeUndefined:
    default:
      return MeasureMode::Undefined;
  }
}

YGSize rnwMeasureTextFunc(YGNodeConstRef node, float width,
                          YGMeasureMode widthMode, float height,
                          YGMeasureMode heightMode) {
  auto* ctx = static_cast<const TextMeasureContext*>(YGNodeGetContext(node));
  if (!ctx || !ctx->measurer) return YGSize{0.0f, 0.0f};
  MeasuredSize measured =
      ctx->measurer->measure(ctx->request, width, toMeasureMode(widthMode),
                             height, toMeasureMode(heightMode));
  float w = (std::isfinite(measured.width) && measured.width > 0.0f)
                ? measured.width
                : 0.0f;
  float h = (std::isfinite(measured.height) && measured.height > 0.0f)
                ? measured.height
                : 0.0f;
  return YGSize{w, h};
}

}  // namespace

void installYogaLayout(jsi::Runtime& rt, TextMeasurer* textMeasurer) {
  if (textMeasurer != nullptr) {
    widgetHost(rt).setProperty(rt, "supportsTextMeasurement", jsi::Value(true));
  }

  auto fn = jsi::Function::createFromHostFunction(
      rt, jsi::PropNameID::forAscii(rt, "host.layout"), 1,
      [textMeasurer](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args,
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
          size_t childCount = 0;
          if (cv.isObject()) {
            jsi::Array children = cv.asObject(rt).asArray(rt);
            childCount = children.size(rt);
            for (size_t s = 0; s < childCount; s++) {
              int idx =
                  static_cast<int>(children.getValueAtIndex(rt, s).asNumber());
              if (idx >= 0 && static_cast<size_t>(idx) < n) {
                YGNodeInsertChild(y[i], y[idx], s);
              }
            }
          }
          // Attach native YGNodeSetMeasureFunc only on leaf nodes carrying
          // `textMeasure` (Yoga forbids measure funcs on nodes with children).
          if (textMeasurer != nullptr && childCount == 0) {
            jsi::Value tmv = node.getProperty(rt, "textMeasure");
            if (tmv.isObject()) {
              jsi::Object tm = tmv.getObject(rt);
              auto ctx = std::make_unique<TextMeasureContext>();
              ctx->measurer = textMeasurer;
              jsi::Value tv = tm.getProperty(rt, "text");
              if (tv.isString()) ctx->request.text = tv.getString(rt).utf8(rt);
              jsi::Value fsv = tm.getProperty(rt, "fontSize");
              if (fsv.isNumber() && fsv.getNumber() > 0) {
                ctx->request.fontSize = static_cast<float>(fsv.getNumber());
              }
              auto runs = tm.getProperty(rt, "textRunsJSON");
              if (runs.isString()) ctx->request.textRunsJSON = runs.getString(rt).utf8(rt);
              jsi::Value fwv = tm.getProperty(rt, "fontWeight");
              if (fwv.isString()) {
                ctx->request.fontWeight = fwv.getString(rt).utf8(rt);
              }
              jsi::Value lhv = tm.getProperty(rt, "lineHeight");
              if (lhv.isNumber() && lhv.getNumber() > 0) {
                ctx->request.lineHeight = static_cast<float>(lhv.getNumber());
              }
              jsi::Value nlv = tm.getProperty(rt, "numberOfLines");
              if (nlv.isNumber() && nlv.getNumber() > 0) {
                ctx->request.numberOfLines = static_cast<int>(nlv.getNumber());
              }
              jsi::Value scv = tm.getProperty(rt, "fontScale");
              if (scv.isNumber() && scv.getNumber() > 0) {
                ctx->request.fontScale = static_cast<float>(scv.getNumber());
              }
              YGNodeSetContext(y[i], ctx.get());
              YGNodeSetNodeType(y[i], YGNodeTypeText);
              YGNodeSetMeasureFunc(y[i], &rnwMeasureTextFunc);
              bag.measureContexts.push_back(std::move(ctx));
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
            y[root], availableSize(input.getProperty(rt, "width")),
            availableSize(input.getProperty(rt, "height")), YGDirectionLTR);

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
  widgetHost(rt).setProperty(rt, "layout", fn);
}

}  // namespace rnwcore
