// JNI host for the headless widget runtime. One-shot: every render boots a
// fresh Hermes runtime, evaluates the JS bundle, calls the registered render
// entry, and discards the runtime. Mirrors react-native-watchos' RNWHermesHost
// but far lighter — no TurboModules / UIManager / event bridge: a widget has no
// live JS at display time, so the JS tree is serialized to JSON and returned
// directly (string in, string out).
//
// All payloads cross JNI as byte[] (UTF-8), not jstring, so emoji and other
// supplementary-plane characters survive (JNI's GetStringUTFChars yields
// modified UTF-8 / CESU-8, which Hermes would misread).

#include <jni.h>
#include <android/log.h>

#include <hermes/hermes.h>
#include <jsi/jsi.h>
#include <yoga/Yoga.h>

#include <cstdlib>
#include <memory>
#include <string>
#include <utility>
#include <vector>

namespace jsi = facebook::jsi;

#define LOG_TAG "RNWidgetHermes"
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)

namespace {

std::string toStdString(JNIEnv *env, jbyteArray arr) {
  if (arr == nullptr) {
    return {};
  }
  const jsize len = env->GetArrayLength(arr);
  std::string out(static_cast<size_t>(len), '\0');
  if (len > 0) {
    env->GetByteArrayRegion(arr, 0, len, reinterpret_cast<jbyte *>(&out[0]));
  }
  return out;
}

jbyteArray toByteArray(JNIEnv *env, const std::string &s) {
  jbyteArray arr = env->NewByteArray(static_cast<jsize>(s.size()));
  if (arr != nullptr && !s.empty()) {
    env->SetByteArrayRegion(
        arr, 0, static_cast<jsize>(s.size()),
        reinterpret_cast<const jbyte *>(s.data()));
  }
  return arr;
}

// Minimal console -> logcat bootstrap. The bundle's setupConsole.ts replaces
// `console` with multi-arg formatting that still routes through __RNW_log, so
// these messages reach `adb logcat -s RNWidgetHermes`.
void installConsole(jsi::Runtime &rt) {
  auto logFn = jsi::Function::createFromHostFunction(
      rt, jsi::PropNameID::forAscii(rt, "__RNW_log"), 2,
      [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args,
         size_t count) -> jsi::Value {
        if (count < 2 || !args[0].isString() || !args[1].isString()) {
          return jsi::Value::undefined();
        }
        const std::string level = args[0].getString(rt).utf8(rt);
        const std::string message = args[1].getString(rt).utf8(rt);
        int prio = ANDROID_LOG_INFO;
        if (level == "warn") {
          prio = ANDROID_LOG_WARN;
        } else if (level == "error") {
          prio = ANDROID_LOG_ERROR;
        }
        __android_log_print(prio, LOG_TAG, "%s", message.c_str());
        return jsi::Value::undefined();
      });
  rt.global().setProperty(rt, "__RNW_log", logFn);

  static const char *kBootstrap =
      "globalThis.console = {"
      "  log:   function(m){ globalThis.__RNW_log('log',   String(m)); },"
      "  warn:  function(m){ globalThis.__RNW_log('warn',  String(m)); },"
      "  error: function(m){ globalThis.__RNW_log('error', String(m)); },"
      "  info:  function(m){ globalThis.__RNW_log('info',  String(m)); }"
      "};";
  rt.evaluateJavaScript(
      std::make_shared<jsi::StringBuffer>(std::string(kBootstrap)),
      "rnw://console-bootstrap.js");
}

// Scheduling globals React + our polyfills expect. Hermes' withMicrotaskQueue
// powers Promises / drainMicrotasks internally but does NOT expose a global
// `queueMicrotask`, and a bare runtime has no timers. The widget render is a
// synchronous one-shot (renderWidgetOnce -> flushSyncWork) with no event loop,
// so we back `queueMicrotask` with Hermes' own queue and make `setTimeout`
// defer onto it (delay ignored) — anything deferred runs on the post-render
// drainMicrotasks(). setInterval is a no-op: there's no live loop.
void installScheduling(jsi::Runtime &rt) {
  static const char *kScheduling =
      "(function (g) {"
      "  if (typeof g.queueMicrotask !== 'function') {"
      "    g.queueMicrotask = function (cb) { Promise.resolve().then(cb); };"
      "  }"
      "  var timers = Object.create(null);"
      "  var nextId = 1;"
      "  g.setTimeout = function (cb, ms) {"
      "    var id = nextId++; timers[id] = 1;"
      "    g.queueMicrotask(function () {"
      "      if (timers[id]) { delete timers[id];"
      "        if (typeof cb === 'function') cb(); }"
      "    });"
      "    return id;"
      "  };"
      "  g.clearTimeout = function (id) { delete timers[id]; };"
      "  g.setInterval = function () { return 0; };"
      "  g.clearInterval = function () {};"
      "})(globalThis);";
  rt.evaluateJavaScript(
      std::make_shared<jsi::StringBuffer>(std::string(kScheduling)),
      "rnw://scheduling-bootstrap.js");
}

// --- Yoga layout engine (__RNW_YOGA_LAYOUT) ---------------------------------
// The JS layout pass (src/layout) builds a neutral "Yoga IR" and calls this to
// compute frames. We map IR -> Yoga C API exactly as test/yogaExecutorNode.mjs
// maps IR -> the yoga-layout npm package, so on-device layout matches the Node
// test. Yoga symbols come from libreactnative.so (linked via prefab).

struct EdgeName {
  const char *name;
  YGEdge edge;
};

const EdgeName kEdges[] = {
    {"left", YGEdgeLeft},     {"top", YGEdgeTop},
    {"right", YGEdgeRight},   {"bottom", YGEdgeBottom},
    {"start", YGEdgeStart},   {"end", YGEdgeEnd},
    {"horizontal", YGEdgeHorizontal}, {"vertical", YGEdgeVertical},
    {"all", YGEdgeAll},
};

// Apply a Length (number=point | "<n>%"=percent | "auto") via setter pointers.
void applyLen(jsi::Runtime &rt, const jsi::Object &style, const char *key,
              void (*setPoint)(YGNodeRef, float),
              void (*setPercent)(YGNodeRef, float),
              void (*setAuto)(YGNodeRef), YGNodeRef node) {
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

void applyEdges(jsi::Runtime &rt, const jsi::Object &style, const char *key,
                void (*setPoint)(YGNodeRef, YGEdge, float),
                void (*setPercent)(YGNodeRef, YGEdge, float),
                void (*setAuto)(YGNodeRef, YGEdge), YGNodeRef node) {
  jsi::Value ev = style.getProperty(rt, key);
  if (!ev.isObject()) return;
  jsi::Object edges = ev.getObject(rt);
  for (const auto &e : kEdges) {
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

void applyYogaStyle(jsi::Runtime &rt, YGNodeRef node, const jsi::Object &style) {
  jsi::Value v;
  v = style.getProperty(rt, "flexDirection");
  if (v.isNumber()) YGNodeStyleSetFlexDirection(node, static_cast<YGFlexDirection>((int)v.getNumber()));
  v = style.getProperty(rt, "justifyContent");
  if (v.isNumber()) YGNodeStyleSetJustifyContent(node, static_cast<YGJustify>((int)v.getNumber()));
  v = style.getProperty(rt, "alignItems");
  if (v.isNumber()) YGNodeStyleSetAlignItems(node, static_cast<YGAlign>((int)v.getNumber()));
  v = style.getProperty(rt, "alignSelf");
  if (v.isNumber()) YGNodeStyleSetAlignSelf(node, static_cast<YGAlign>((int)v.getNumber()));
  v = style.getProperty(rt, "alignContent");
  if (v.isNumber()) YGNodeStyleSetAlignContent(node, static_cast<YGAlign>((int)v.getNumber()));
  v = style.getProperty(rt, "flexWrap");
  if (v.isNumber()) YGNodeStyleSetFlexWrap(node, static_cast<YGWrap>((int)v.getNumber()));
  v = style.getProperty(rt, "positionType");
  if (v.isNumber()) YGNodeStyleSetPositionType(node, static_cast<YGPositionType>((int)v.getNumber()));
  v = style.getProperty(rt, "display");
  if (v.isNumber()) YGNodeStyleSetDisplay(node, static_cast<YGDisplay>((int)v.getNumber()));

  v = style.getProperty(rt, "flexGrow");
  if (v.isNumber()) YGNodeStyleSetFlexGrow(node, static_cast<float>(v.getNumber()));
  v = style.getProperty(rt, "flexShrink");
  if (v.isNumber()) YGNodeStyleSetFlexShrink(node, static_cast<float>(v.getNumber()));
  v = style.getProperty(rt, "aspectRatio");
  if (v.isNumber()) YGNodeStyleSetAspectRatio(node, static_cast<float>(v.getNumber()));

  applyLen(rt, style, "flexBasis", YGNodeStyleSetFlexBasis, YGNodeStyleSetFlexBasisPercent, YGNodeStyleSetFlexBasisAuto, node);
  applyLen(rt, style, "width", YGNodeStyleSetWidth, YGNodeStyleSetWidthPercent, YGNodeStyleSetWidthAuto, node);
  applyLen(rt, style, "height", YGNodeStyleSetHeight, YGNodeStyleSetHeightPercent, YGNodeStyleSetHeightAuto, node);
  applyLen(rt, style, "minWidth", YGNodeStyleSetMinWidth, YGNodeStyleSetMinWidthPercent, nullptr, node);
  applyLen(rt, style, "minHeight", YGNodeStyleSetMinHeight, YGNodeStyleSetMinHeightPercent, nullptr, node);
  applyLen(rt, style, "maxWidth", YGNodeStyleSetMaxWidth, YGNodeStyleSetMaxWidthPercent, nullptr, node);
  applyLen(rt, style, "maxHeight", YGNodeStyleSetMaxHeight, YGNodeStyleSetMaxHeightPercent, nullptr, node);

  applyEdges(rt, style, "margin", YGNodeStyleSetMargin, YGNodeStyleSetMarginPercent, YGNodeStyleSetMarginAuto, node);
  applyEdges(rt, style, "padding", YGNodeStyleSetPadding, YGNodeStyleSetPaddingPercent, nullptr, node);
  applyEdges(rt, style, "position", YGNodeStyleSetPosition, YGNodeStyleSetPositionPercent, YGNodeStyleSetPositionAuto, node);

  jsi::Value gv = style.getProperty(rt, "gap");
  if (gv.isObject()) {
    jsi::Object g = gv.getObject(rt);
    jsi::Value a = g.getProperty(rt, "all");
    if (a.isNumber()) YGNodeStyleSetGap(node, YGGutterAll, static_cast<float>(a.getNumber()));
    jsi::Value r = g.getProperty(rt, "row");
    if (r.isNumber()) YGNodeStyleSetGap(node, YGGutterRow, static_cast<float>(r.getNumber()));
    jsi::Value c = g.getProperty(rt, "column");
    if (c.isNumber()) YGNodeStyleSetGap(node, YGGutterColumn, static_cast<float>(c.getNumber()));
  }
}

float availableSize(jsi::Runtime &rt, const jsi::Value &v) {
  return v.isNumber() ? static_cast<float>(v.getNumber()) : YGUndefined;
}

void installYogaLayout(jsi::Runtime &rt) {
  auto fn = jsi::Function::createFromHostFunction(
      rt, jsi::PropNameID::forAscii(rt, "__RNW_YOGA_LAYOUT"), 1,
      [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args,
         size_t count) -> jsi::Value {
        if (count < 1 || !args[0].isObject()) return jsi::Array(rt, 0);
        jsi::Object input = args[0].getObject(rt);
        jsi::Array nodes = input.getProperty(rt, "nodes").asObject(rt).asArray(rt);
        const size_t n = nodes.size(rt);

        std::vector<YGNodeRef> y(n);
        for (size_t i = 0; i < n; i++) y[i] = YGNodeNew();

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
            int idx = static_cast<int>(children.getValueAtIndex(rt, s).asNumber());
            if (idx >= 0 && static_cast<size_t>(idx) < n) {
              YGNodeInsertChild(y[i], y[idx], s);
            }
          }
        }

        const int root = static_cast<int>(input.getProperty(rt, "root").asNumber());
        YGNodeCalculateLayout(y[root], availableSize(rt, input.getProperty(rt, "width")),
                              availableSize(rt, input.getProperty(rt, "height")),
                              YGDirectionLTR);

        jsi::Array result(rt, n);
        for (size_t i = 0; i < n; i++) {
          jsi::Object f(rt);
          f.setProperty(rt, "left", (double)YGNodeLayoutGetLeft(y[i]));
          f.setProperty(rt, "top", (double)YGNodeLayoutGetTop(y[i]));
          f.setProperty(rt, "width", (double)YGNodeLayoutGetWidth(y[i]));
          f.setProperty(rt, "height", (double)YGNodeLayoutGetHeight(y[i]));
          result.setValueAtIndex(rt, i, f);
        }
        if (n > 0 && root >= 0 && static_cast<size_t>(root) < n) {
          YGNodeFreeRecursive(y[root]);
        }
        return result;
      });
  rt.global().setProperty(rt, "__RNW_YOGA_LAYOUT", fn);
}

std::string jsonEscape(const std::string &in) {
  std::string out;
  out.reserve(in.size() + 16);
  for (char c : in) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default: out += c;
    }
  }
  return out;
}

// Wrap a message in a one-Text error card matching the SerializedNode[] shape
// WidgetRenderer consumes, so a native-side failure still draws *something*
// instead of a blank widget.
std::string errorJson(const std::string &message) {
  const std::string escaped = jsonEscape(message);
  return "[{\"tag\":1,\"kind\":\"element\",\"type\":\"View\",\"props\":{\"style\""
         ":{\"padding\":12,\"backgroundColor\":\"#7F1D1D\"}},\"children\":[{"
         "\"tag\":2,\"kind\":\"element\",\"type\":\"Text\",\"props\":{\"style\":"
         "{\"color\":\"#FECACA\",\"fontSize\":12}},\"children\":[{\"tag\":3,"
         "\"kind\":\"text\",\"text\":\"" +
         escaped + "\"}]}]}]";
}

// Boot a fresh one-shot Hermes runtime, install host globals, evaluate the
// bundle, and drain. Shared by the render and action-invoke paths — both boot a
// throwaway runtime in the app process (memory: "Android has no 30MB wall").
std::unique_ptr<jsi::Runtime> bootRuntime(std::string bundle) {
  auto config = ::hermes::vm::RuntimeConfig::Builder()
                    .withMicrotaskQueue(true)
                    .build();
  std::unique_ptr<jsi::Runtime> runtime =
      facebook::hermes::makeHermesRuntime(config);
  jsi::Runtime &rt = *runtime;
  installConsole(rt);
  installScheduling(rt);
  installYogaLayout(rt);
  // Hermes auto-detects source vs. bytecode from the buffer header, so this
  // works unchanged when we switch to a precompiled .hbc later. Drain once so
  // module-init work (defineAction / registerWidget side effects) settles.
  rt.evaluateJavaScript(
      std::make_shared<jsi::StringBuffer>(std::move(bundle)),
      "widget.bundle.js");
  rt.drainMicrotasks();
  return runtime;
}

}  // namespace

extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_appsent_widget_HermesWidgetHost_nativeRender(
    JNIEnv *env, jobject /*thiz*/, jbyteArray bundleBytes,
    jbyteArray propsBytes, jbyteArray widgetNameBytes, jint widthDp,
    jint heightDp, jbyteArray storageBytes) {
  std::string bundle = toStdString(env, bundleBytes);
  std::string props = toStdString(env, propsBytes);
  const std::string widgetName = toStdString(env, widgetNameBytes);
  const std::string storage = toStdString(env, storageBytes);

  // Opts the render entry forwards to the Yoga layout pass + widget selection.
  std::string opts = "{\"width\":" + std::to_string((int)widthDp) +
                     ",\"height\":" + std::to_string((int)heightDp);
  if (!widgetName.empty()) {
    opts += ",\"widget\":\"" + jsonEscape(widgetName) + "\"";
  }
  opts += "}";

  std::string result;
  try {
    std::unique_ptr<jsi::Runtime> runtime = bootRuntime(std::move(bundle));
    jsi::Runtime &rt = *runtime;

    jsi::Value entryVal = rt.global().getProperty(rt, "__RNW_WIDGET_RENDER");
    if (!entryVal.isObject() ||
        !entryVal.getObject(rt).isFunction(rt)) {
      LOGE("__RNW_WIDGET_RENDER missing after bundle eval");
      return toByteArray(
          env, errorJson("Bundle did not define __RNW_WIDGET_RENDER. Did the "
                         "entry call registerWidget()?"));
    }
    jsi::Function entry = entryVal.getObject(rt).getFunction(rt);

    // __RNW_WIDGET_RENDER(propsJson, optsJson, storageJson) — opts carries cell
    // size + name; storage is the persisted WidgetStorage snapshot.
    std::vector<jsi::Value> callArgs;
    callArgs.emplace_back(
        jsi::String::createFromUtf8(rt, props.empty() ? "{}" : props));
    callArgs.emplace_back(jsi::String::createFromUtf8(rt, opts));
    callArgs.emplace_back(
        jsi::String::createFromUtf8(rt, storage.empty() ? "{}" : storage));
    // Bind to `const Value*` so overload resolution picks the
    // call(Runtime&, const Value*, size_t) overload — passing the raw
    // vector data()/size() instead deduces the variadic call<Args...>
    // template, which tries to convert a pointer to a Value and fails.
    const jsi::Value *argsPtr = callArgs.data();
    jsi::Value out = entry.call(rt, argsPtr, callArgs.size());
    rt.drainMicrotasks();

    if (out.isString()) {
      result = out.getString(rt).utf8(rt);
    } else {
      result = errorJson("__RNW_WIDGET_RENDER did not return a string");
    }
    // runtime (and the Hermes VM) destroyed here — one-shot per render.
  } catch (const jsi::JSError &e) {
    LOGE("JS error: %s", e.getMessage().c_str());
    result = errorJson(std::string("JS error: ") + e.getMessage());
  } catch (const std::exception &e) {
    LOGE("native error: %s", e.what());
    result = errorJson(std::string("Native error: ") + e.what());
  } catch (...) {
    LOGE("unknown native error");
    result = errorJson("Unknown native error");
  }

  return toByteArray(env, result);
}

extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_appsent_widget_HermesWidgetHost_nativeInvokeAction(
    JNIEnv *env, jobject /*thiz*/, jbyteArray bundleBytes,
    jbyteArray nameBytes, jbyteArray paramsBytes, jbyteArray storageBytes) {
  std::string bundle = toStdString(env, bundleBytes);
  const std::string name = toStdString(env, nameBytes);
  const std::string params = toStdString(env, paramsBytes);
  const std::string storage = toStdString(env, storageBytes);

  // Action result envelope: {"ok":bool,"result"|"error":...} as a JSON string.
  std::string result;
  try {
    std::unique_ptr<jsi::Runtime> runtime = bootRuntime(std::move(bundle));
    jsi::Runtime &rt = *runtime;

    jsi::Value actionsVal = rt.global().getProperty(rt, "__RNW_ACTIONS");
    jsi::Value invokeVal = actionsVal.isObject()
        ? actionsVal.getObject(rt).getProperty(rt, "invoke")
        : jsi::Value::undefined();
    if (!invokeVal.isObject() || !invokeVal.getObject(rt).isFunction(rt)) {
      LOGE("__RNW_ACTIONS.invoke missing after bundle eval");
      return toByteArray(
          env,
          "{\"ok\":false,\"error\":\"bundle did not install __RNW_ACTIONS\"}");
    }
    jsi::Function invoke = invokeVal.getObject(rt).getFunction(rt);

    // __RNW_ACTIONS.invoke(name, paramsJson, storageJson)
    std::vector<jsi::Value> callArgs;
    callArgs.emplace_back(jsi::String::createFromUtf8(rt, name));
    callArgs.emplace_back(
        jsi::String::createFromUtf8(rt, params.empty() ? "{}" : params));
    callArgs.emplace_back(
        jsi::String::createFromUtf8(rt, storage.empty() ? "{}" : storage));
    const jsi::Value *argsPtr = callArgs.data();
    jsi::Value out = invoke.call(rt, argsPtr, callArgs.size());
    // Drain so any microtask work the handler scheduled completes before we
    // discard the runtime.
    rt.drainMicrotasks();

    result = out.isString()
        ? out.getString(rt).utf8(rt)
        : "{\"ok\":false,\"error\":\"invoke did not return a string\"}";
  } catch (const jsi::JSError &e) {
    LOGE("action JS error: %s", e.getMessage().c_str());
    result = "{\"ok\":false,\"error\":\"" + jsonEscape(e.getMessage()) + "\"}";
  } catch (const std::exception &e) {
    LOGE("action native error: %s", e.what());
    result = "{\"ok\":false,\"error\":\"" + jsonEscape(e.what()) + "\"}";
  } catch (...) {
    LOGE("unknown action error");
    result = "{\"ok\":false,\"error\":\"unknown native error\"}";
  }

  return toByteArray(env, result);
}
