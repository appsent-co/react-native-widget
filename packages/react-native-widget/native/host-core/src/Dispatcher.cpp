// Orchestration cores for the render / invokeAction / loadAndRender / policy
// pipelines. Platform log sinks on the catch paths route through the injected
// Logger; the returned JSON is identical across platforms.

#include "rnwcore/Dispatcher.h"

#include <cmath>
#include <locale>
#include <sstream>
#include <utility>
#include <vector>

#include "rnwcore/AsyncPump.h"  // LoadState / Mailbox / pumpLoad / extractLoadData
#include "rnwcore/Errors.h"     // jsonEscape / errorCardJson / actionErrorJson
#include "rnwcore/Runtime.h"    // RuntimeCradle

namespace rnwcore {

namespace {

constexpr const char* kNeverPolicy = "{\"kind\":\"never\"}";

// Read __RNW_WIDGET_POLICY(widgetName) from an already-live runtime so
// render/loadAndRender return (tree, policy) in ONE Hermes boot. Never throws.
std::string readPolicyInRuntime(jsi::Runtime& rt,
                                const std::string& widgetName) {
  try {
    jsi::Value policyVal = rt.global().getProperty(rt, "__RNW_WIDGET_POLICY");
    if (!policyVal.isObject() || !policyVal.getObject(rt).isFunction(rt)) {
      return kNeverPolicy;
    }
    jsi::Function policyFn = policyVal.getObject(rt).getFunction(rt);
    jsi::Value out = policyFn.call(
        rt, jsi::String::createFromUtf8(
                rt, widgetName.empty() ? "default" : widgetName));
    rt.drainMicrotasks(kMicrotaskBudget);
    return out.isString() ? out.getString(rt).utf8(rt) : kNeverPolicy;
  } catch (...) {
    return kNeverPolicy;
  }
}

// Check whether JS renderRegisteredWidget recorded a render failure in
// globalThis.__RNW_LAST_ERROR. Returns empty string on success.
std::string readLastRenderError(jsi::Runtime& rt) {
  try {
    jsi::Value errVal = rt.global().getProperty(rt, "__RNW_LAST_ERROR");
    if (errVal.isString()) {
      return errVal.getString(rt).utf8(rt);
    }
  } catch (...) {
  }
  return {};
}

// Attach onSettle/onErr handlers to a JS Promise<string> and drive pumpLoad to
// settlement or deadlineMs. Shared by __RNW_LOAD and async __RNW_ACTIONS.invoke.
void pumpStringPromise(jsi::Runtime& rt, jsi::Object& p, LoadState& st,
                       int deadlineMs, const char* nonStringErr,
                       const char* defaultRejectMsg) {
  auto onSettle = jsi::Function::createFromHostFunction(
      rt, jsi::PropNameID::forAscii(rt, "onSettle"), 1,
      [&st, nonStringErr](jsi::Runtime& rt, const jsi::Value&,
                          const jsi::Value* a, size_t c) -> jsi::Value {
        st.settled = true;
        st.loadResult = (c >= 1 && a[0].isString())
                            ? a[0].getString(rt).utf8(rt)
                            : actionErrorJson(nonStringErr);
        return jsi::Value::undefined();
      });
  auto onErr = jsi::Function::createFromHostFunction(
      rt, jsi::PropNameID::forAscii(rt, "onErr"), 1,
      [&st, defaultRejectMsg](jsi::Runtime& rt, const jsi::Value&,
                              const jsi::Value* a, size_t c) -> jsi::Value {
        st.settled = true;
        std::string m = defaultRejectMsg;
        if (c >= 1) {
          try {
            m = a[0].isString() ? a[0].getString(rt).utf8(rt)
                                : a[0].toString(rt).utf8(rt);
          } catch (...) {
          }
        }
        st.loadResult = actionErrorJson(m);
        return jsi::Value::undefined();
      });
  jsi::Function thenFn = p.getPropertyAsFunction(rt, "then");
  thenFn.callWithThis(rt, p, onSettle, onErr);
  pumpLoad(rt, st, deadlineMs);
}

// Validate and canonicalize an optional JSON object string inside the live JSI
// runtime so malformed `configJson` (e.g. "{broken}" or "{}{}") can NEVER break
// `JSON.parse(optsJson)` and wipe out width/height/widget/family.
std::string sanitizeConfigJson(jsi::Runtime& rt, const std::string& raw) {
  if (raw.empty()) return {};
  try {
    jsi::Value jsonVal = rt.global().getProperty(rt, "JSON");
    if (!jsonVal.isObject()) return {};
    jsi::Object jsonObj = jsonVal.getObject(rt);
    jsi::Function parseFn = jsonObj.getPropertyAsFunction(rt, "parse");
    jsi::Value parsed =
        parseFn.call(rt, jsi::String::createFromUtf8(rt, raw));
    if (!parsed.isObject() || parsed.getObject(rt).isArray(rt)) return {};
    jsi::Function stringifyFn = jsonObj.getPropertyAsFunction(rt, "stringify");
    jsi::Value canonical = stringifyFn.call(rt, parsed);
    if (!canonical.isString()) return {};
    std::string out = canonical.getString(rt).utf8(rt);
    return out == "{}" ? std::string{} : out;
  } catch (...) {
    return {};
  }
}

}  // namespace

// Trim ASCII whitespace and check whether `raw` looks like a JSON object `{...}`
// so malformed config strings can never break the serialized RenderOpts JSON.
std::string trimJsonObject(const std::string& raw) {
  size_t start = 0;
  while (start < raw.size() &&
         (raw[start] == ' ' || raw[start] == '\t' || raw[start] == '\r' ||
          raw[start] == '\n')) {
    ++start;
  }
  size_t end = raw.size();
  while (end > start &&
         (raw[end - 1] == ' ' || raw[end - 1] == '\t' ||
          raw[end - 1] == '\r' || raw[end - 1] == '\n')) {
    --end;
  }
  if (end - start < 2 || raw[start] != '{' || raw[end - 1] != '}') {
    return {};
  }
  return raw.substr(start, end - start);
}

// {"width":W,"height":H[,"widget":"name"][,"colorScheme":"dark"][,"fontScale":1.2][,"family":"systemMedium"][,"config":{...}]}
std::string RenderOpts::toJsonForVariant(
    double variantWidth, double variantHeight, const std::string& variantFamily,
    const std::string& schemeOverride) const {
  std::string out = "{\"width\":" + std::to_string((int)variantWidth) +
                    ",\"height\":" + std::to_string((int)variantHeight);
  if (!widgetName.empty()) {
    out += ",\"widget\":\"" + jsonEscape(widgetName) + "\"";
  }
  if (!schemeOverride.empty()) {
    out += ",\"colorScheme\":\"" + jsonEscape(schemeOverride) + "\"";
  }
  if (std::isfinite(fontScale) && fontScale > 0.0) {
    std::ostringstream oss;
    oss.imbue(std::locale::classic());
    oss << fontScale;
    out += ",\"fontScale\":" + oss.str();
  }
  if (!variantFamily.empty()) {
    out += ",\"family\":\"" + jsonEscape(variantFamily) + "\"";
  }
  const std::string cfg = trimJsonObject(configJson);
  if (!cfg.empty()) {
    out += ",\"config\":" + cfg;
  }
  out += "}";
  return out;
}

std::string RenderOpts::toJsonWithColorScheme(
    const std::string& schemeOverride) const {
  return toJsonForVariant(width, height, family, schemeOverride);
}

std::string RenderOpts::toJson() const {
  return toJsonWithColorScheme(colorScheme);
}

namespace {

// Run __RNW_WIDGET_RENDER inside an already-live runtime for one render pass
// (optional 4th `data` arg when `hasData` is true). Populates `outTree` and
// sets `res.ok = false` + `res.error` if JS recorded `__RNW_LAST_ERROR` or
// returned a non-string.
void invokeRenderPass(jsi::Runtime& rt, jsi::Function& entry,
                      const std::string& props, const std::string& optsJson,
                      const std::string& storage, const std::string* dataJson,
                      std::string& outTree, RenderResult& res) {
  std::vector<jsi::Value> callArgs;
  callArgs.emplace_back(
      jsi::String::createFromUtf8(rt, props.empty() ? "{}" : props));
  callArgs.emplace_back(jsi::String::createFromUtf8(rt, optsJson));
  callArgs.emplace_back(
      jsi::String::createFromUtf8(rt, storage.empty() ? "{}" : storage));
  if (dataJson != nullptr) {
    callArgs.emplace_back(jsi::String::createFromUtf8(rt, *dataJson));
  }
  const jsi::Value* argsPtr = callArgs.data();
  jsi::Value out = entry.call(rt, argsPtr, callArgs.size());
  rt.drainMicrotasks(kMicrotaskBudget);

  if (!out.isString()) {
    res.ok = false;
    if (res.error.empty()) {
      res.error = "__RNW_WIDGET_RENDER did not return a string";
    }
    outTree = errorCardJson(res.error);
  } else {
    outTree = out.getString(rt).utf8(rt);
    std::string jsErr = readLastRenderError(rt);
    if (!jsErr.empty()) {
      res.ok = false;
      if (res.error.empty()) {
        res.error = std::move(jsErr);
      }
    }
  }
}

}  // namespace

RenderResult Dispatcher::renderWithPolicy(const std::string& props,
                                          const RenderOpts& opts,
                                          const std::string& storage) {
  GateGuard gate{host_.gate};  // all boots are gated, not just load

  RenderResult res;
  if (!bundle_) {
    res.ok = false;
    res.error = "could not open widget bundle";
    res.treeJson = errorCardJson(res.error);
    return res;
  }

  try {
    auto cradle = RuntimeCradle::boot(
        bundle_, "widget.bundle.js", host_.vm, *host_.logger,
        /*http=*/nullptr, /*loadState=*/nullptr, TransportTimeouts{},
        host_.textMeasurer);
    jsi::Runtime& rt = cradle->rt();

    jsi::Value entryVal = rt.global().getProperty(rt, "__RNW_WIDGET_RENDER");
    if (!entryVal.isObject() || !entryVal.getObject(rt).isFunction(rt)) {
      res.ok = false;
      res.error =
          "Bundle did not define __RNW_WIDGET_RENDER. Did the entry call "
          "registerWidget()?";
      res.treeJson = errorCardJson(res.error);
      return res;
    }
    jsi::Function entry = entryVal.getObject(rt).getFunction(rt);

    RenderOpts safeOpts = opts;
    if (!safeOpts.configJson.empty()) {
      safeOpts.configJson = sanitizeConfigJson(rt, safeOpts.configJson);
    }

    if (!safeOpts.sizes.empty()) {
      res.sizeTrees.reserve(safeOpts.sizes.size());
      for (const auto& variant : safeOpts.sizes) {
        std::string variantTree;
        const std::string& fam =
            variant.family.empty() ? safeOpts.family : variant.family;
        invokeRenderPass(rt, entry, props,
                         safeOpts.toJsonForVariant(variant.width, variant.height,
                                                   fam, safeOpts.colorScheme),
                         storage, /*dataJson=*/nullptr, variantTree, res);
        res.sizeTrees.push_back(std::move(variantTree));
        if (!res.ok) break;
      }
      res.treeJson = res.sizeTrees.empty()
                         ? std::string("[]")
                         : (res.ok ? res.sizeTrees.front()
                                   : res.sizeTrees.back());
    } else if (safeOpts.renderBothColorSchemes) {
      invokeRenderPass(rt, entry, props,
                       safeOpts.toJsonWithColorScheme("light"), storage,
                       /*dataJson=*/nullptr, res.treeJson, res);
      if (res.ok) {
        invokeRenderPass(rt, entry, props,
                         safeOpts.toJsonWithColorScheme("dark"), storage,
                         /*dataJson=*/nullptr, res.darkTreeJson, res);
      }
    } else {
      invokeRenderPass(rt, entry, props, safeOpts.toJson(), storage,
                       /*dataJson=*/nullptr, res.treeJson, res);
    }
    host_.logger->mark("after-render");  // render is the memory high-water mark

    // Read refresh policy inside the SAME boot (eliminates double-boot).
    res.policyJson = readPolicyInRuntime(rt, opts.widgetName);
    host_.logger->mark("after-policy");
    return res;
  } catch (const jsi::JSError& e) {
    host_.logger->log(Logger::Level::Error, "JS error: " + e.getMessage());
    res.ok = false;
    res.error = std::string("JS error: ") + e.getMessage();
    res.treeJson = errorCardJson(res.error);
    return res;
  } catch (const std::exception& e) {
    host_.logger->log(Logger::Level::Error,
                      std::string("native error: ") + e.what());
    res.ok = false;
    res.error = std::string("Native error: ") + e.what();
    res.treeJson = errorCardJson(res.error);
    return res;
  } catch (...) {
    res.ok = false;
    res.error = "Unknown native error";
    res.treeJson = errorCardJson(res.error);
    return res;
  }
}

std::string Dispatcher::render(const std::string& props, const RenderOpts& opts,
                               const std::string& storage) {
  return renderWithPolicy(props, opts, storage).treeJson;
}

// Boots a runtime (with __RNW_FETCH installed when host_.http != nullptr so
// async actions can `await fetch()`), calls __RNW_ACTIONS.invoke(name, params,
// storage), pumps if it returns a Promise, drains, and returns the {ok,...}
// envelope string.
std::string Dispatcher::invokeAction(const std::string& name,
                                     const std::string& params,
                                     const std::string& storage,
                                     int deadlineMs) {
  GateGuard gate{host_.gate};

  if (!bundle_) {
    return actionErrorJson("bundle file not found");
  }

  const int dl = deadlineMs > 0 ? deadlineMs : kDefaultActionDeadlineMs;

  // Declared before cradle so LoadState outlives ~RuntimeCradle when http is
  // wired (the cradle's dtor runs ordered teardown through loadState_).
  LoadState st;
  st.mbx = std::make_shared<Mailbox>();
  HttpClient* http = host_.http;
  LoadState* loadStatePtr = http ? &st : nullptr;

  std::unique_ptr<RuntimeCradle> cradle;

  try {
    cradle = RuntimeCradle::boot(bundle_, "widget.bundle.js", host_.vm,
                                 *host_.logger, http, loadStatePtr,
                                 host_.transport);
    jsi::Runtime& rt = cradle->rt();

    jsi::Value actionsVal = rt.global().getProperty(rt, "__RNW_ACTIONS");
    jsi::Value invokeVal =
        actionsVal.isObject()
            ? actionsVal.getObject(rt).getProperty(rt, "invoke")
            : jsi::Value::undefined();
    if (!invokeVal.isObject() || !invokeVal.getObject(rt).isFunction(rt)) {
      return "{\"ok\":false,\"error\":\"bundle did not install __RNW_ACTIONS\"}";
    }
    jsi::Function invoke = invokeVal.getObject(rt).getFunction(rt);

    std::vector<jsi::Value> callArgs;
    callArgs.emplace_back(jsi::String::createFromUtf8(rt, name));
    callArgs.emplace_back(
        jsi::String::createFromUtf8(rt, params.empty() ? "{}" : params));
    callArgs.emplace_back(
        jsi::String::createFromUtf8(rt, storage.empty() ? "{}" : storage));
    const jsi::Value* argsPtr = callArgs.data();
    jsi::Value out = invoke.call(rt, argsPtr, callArgs.size());

    // Async action: handler returned a Promise<string>. Pump fetch completions
    // + microtasks to settlement or deadline.
    if (out.isObject() && out.getObject(rt).hasProperty(rt, "then")) {
      jsi::Object p = out.getObject(rt);
      pumpStringPromise(rt, p, st, dl, "non-string action result",
                        "action rejected");
      rt.drainMicrotasks(kMicrotaskBudget);
      host_.logger->mark("after-invoke");
      return st.loadResult ? st.loadResult.value()
                           : actionErrorJson("action timed out");
    }

    // Sync action: drain any microtask work and return directly.
    rt.drainMicrotasks();
    host_.logger->mark("after-invoke");

    return out.isString()
               ? out.getString(rt).utf8(rt)
               : "{\"ok\":false,\"error\":\"invoke did not return a string\"}";
  } catch (const jsi::JSError& e) {
    host_.logger->log(Logger::Level::Error,
                      "action JS error: " + e.getMessage());
    return actionErrorJson(e.getMessage());
  } catch (const std::exception& e) {
    host_.logger->log(Logger::Level::Error,
                      std::string("action native error: ") + e.what());
    return actionErrorJson(e.what());
  } catch (...) {
    return actionErrorJson("unknown native error");
  }
}

// Boots ONCE, runs the async data loader (pumping fetch completions on this
// owner thread to the deadline), runs the synchronous render with the loaded
// data injected as the 4th `data` arg, and reads __RNW_WIDGET_POLICY inside
// the SAME runtime.
RenderResult Dispatcher::loadAndRenderWithPolicy(const std::string& props,
                                                 const RenderOpts& opts,
                                                 const std::string& storage,
                                                 const std::string& ctxJson,
                                                 int deadlineMs) {
  GateGuard gate{host_.gate};

  RenderResult res;
  if (!bundle_) {
    res.ok = false;
    res.error = "could not open widget bundle";
    res.treeJson = errorCardJson(res.error);
    return res;
  }

  const TransportTimeouts transport = host_.transport;

  LoadState st;
  st.mbx = std::make_shared<Mailbox>();
  HttpClient* http = host_.http;
  Logger& logger = *host_.logger;

  std::unique_ptr<RuntimeCradle> cradle;

  try {
    cradle = RuntimeCradle::boot(bundle_, "widget.bundle.js", host_.vm, logger,
                                 http, &st, transport, host_.textMeasurer);
    jsi::Runtime& rt = cradle->rt();

    std::string dataJson;
    jsi::Value loadVal = rt.global().getProperty(rt, "__RNW_LOAD");
    if (loadVal.isObject() && loadVal.getObject(rt).isFunction(rt)) {
      jsi::Function loadFn = loadVal.getObject(rt).getFunction(rt);
      jsi::Value pv = loadFn.call(
          rt,
          jsi::String::createFromUtf8(
              rt, opts.widgetName.empty() ? "default" : opts.widgetName),
          jsi::String::createFromUtf8(rt, ctxJson.empty() ? "{}" : ctxJson));
      if (pv.isObject() && pv.getObject(rt).hasProperty(rt, "then")) {
        jsi::Object p = pv.getObject(rt);
        pumpStringPromise(rt, p, st, deadlineMs, "non-string load",
                          "load rejected");
      }
      if (st.loadResult) dataJson = extractLoadData(rt, st.loadResult.value());
    }

    // Reclaim load/parse transients before render allocates the tree.
    rt.drainMicrotasks(kMicrotaskBudget);
    logger.mark("after-load");

    jsi::Value entryVal = rt.global().getProperty(rt, "__RNW_WIDGET_RENDER");
    if (!entryVal.isObject() || !entryVal.getObject(rt).isFunction(rt)) {
      res.ok = false;
      res.error = "Bundle did not define __RNW_WIDGET_RENDER.";
      res.treeJson = errorCardJson(res.error);
      return res;
    }
    jsi::Function entry = entryVal.getObject(rt).getFunction(rt);
    RenderOpts safeOpts = opts;
    if (!safeOpts.configJson.empty()) {
      safeOpts.configJson = sanitizeConfigJson(rt, safeOpts.configJson);
    }

    // 4th `data` arg: "" => renderRegisteredWidget treats it as no data.
    if (!safeOpts.sizes.empty()) {
      res.sizeTrees.reserve(safeOpts.sizes.size());
      for (const auto& variant : safeOpts.sizes) {
        std::string variantTree;
        const std::string& fam =
            variant.family.empty() ? safeOpts.family : variant.family;
        invokeRenderPass(rt, entry, props,
                         safeOpts.toJsonForVariant(variant.width, variant.height,
                                                   fam, safeOpts.colorScheme),
                         storage, &dataJson, variantTree, res);
        res.sizeTrees.push_back(std::move(variantTree));
        if (!res.ok) break;
      }
      res.treeJson = res.sizeTrees.empty()
                         ? std::string("[]")
                         : (res.ok ? res.sizeTrees.front()
                                   : res.sizeTrees.back());
    } else if (safeOpts.renderBothColorSchemes) {
      invokeRenderPass(rt, entry, props,
                       safeOpts.toJsonWithColorScheme("light"), storage,
                       &dataJson, res.treeJson, res);
      if (res.ok) {
        invokeRenderPass(rt, entry, props,
                         safeOpts.toJsonWithColorScheme("dark"), storage,
                         &dataJson, res.darkTreeJson, res);
      }
    } else {
      invokeRenderPass(rt, entry, props, safeOpts.toJson(), storage, &dataJson,
                       res.treeJson, res);
    }
    logger.mark("after-render");

    // Read refresh policy inside the SAME boot (eliminates double-boot).
    res.policyJson = readPolicyInRuntime(rt, opts.widgetName);
    logger.mark("after-policy");
    return res;
  } catch (const jsi::JSError& e) {
    logger.log(Logger::Level::Error,
               "loadAndRender JS error: " + e.getMessage());
    res.ok = false;
    res.error = std::string("JS error: ") + e.getMessage();
    res.treeJson = errorCardJson(res.error);
    return res;
  } catch (const std::exception& e) {
    logger.log(Logger::Level::Error,
               std::string("loadAndRender native error: ") + e.what());
    res.ok = false;
    res.error = std::string("Native error: ") + e.what();
    res.treeJson = errorCardJson(res.error);
    return res;
  } catch (...) {
    res.ok = false;
    res.error = "Unknown native error";
    res.treeJson = errorCardJson(res.error);
    return res;
  }
}

std::string Dispatcher::loadAndRender(const std::string& props,
                                      const RenderOpts& opts,
                                      const std::string& storage,
                                      const std::string& ctxJson,
                                      int deadlineMs) {
  return loadAndRenderWithPolicy(props, opts, storage, ctxJson, deadlineMs)
      .treeJson;
}

std::string Dispatcher::policy(const std::string& widgetName) {
  GateGuard gate{host_.gate};  // all boots are gated, not just load

  if (!bundle_) {
    return kNeverPolicy;
  }

  try {
    auto cradle = RuntimeCradle::boot(bundle_, "widget.bundle.js", host_.vm,
                                      *host_.logger);
    jsi::Runtime& rt = cradle->rt();
    std::string out = readPolicyInRuntime(rt, widgetName);
    host_.logger->mark("after-policy");
    return out;
  } catch (const jsi::JSError& e) {
    host_.logger->log(Logger::Level::Error,
                      "policy JS error: " + e.getMessage());
    return kNeverPolicy;
  } catch (const std::exception& e) {
    host_.logger->log(Logger::Level::Error,
                      std::string("policy native error: ") + e.what());
    return kNeverPolicy;
  } catch (...) {
    return kNeverPolicy;
  }
}

// Validate and canonicalize an optional JSON object string inside the live JSI
// runtime so malformed `configJson` (e.g. "{broken}" or "{}{}") can NEVER break
// `JSON.parse(optsJson)` and wipe out width/height/widget/family.
std::string sanitizeConfigJson(jsi::Runtime& rt, const std::string& raw) {
  if (raw.empty()) return {};
  try {
    jsi::Value jsonVal = rt.global().getProperty(rt, "JSON");
    if (!jsonVal.isObject()) return {};
    jsi::Object jsonObj = jsonVal.getObject(rt);
    jsi::Function parseFn = jsonObj.getPropertyAsFunction(rt, "parse");
    jsi::Value parsed =
        parseFn.call(rt, jsi::String::createFromUtf8(rt, raw));
    if (!parsed.isObject() || parsed.getObject(rt).isArray(rt)) return {};
    jsi::Function stringifyFn = jsonObj.getPropertyAsFunction(rt, "stringify");
    jsi::Value canonical = stringifyFn.call(rt, parsed);
    if (!canonical.isString()) return {};
    std::string out = canonical.getString(rt).utf8(rt);
    return out == "{}" ? std::string{} : out;
  } catch (...) {
    return {};
  }
}

}  // namespace rnwcore
