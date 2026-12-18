// Orchestration cores for the render / invokeAction / loadAndRender / policy
// pipelines. Platform log sinks on the catch paths route through the injected
// Logger; the returned JSON is identical across platforms.

#include "rnwcore/Dispatcher.h"

#include <cmath>
#include <locale>
#include <optional>
#include <sstream>
#include <utility>

#include "rnwcore/AsyncPump.h"
#include "rnwcore/Errors.h"
#include "rnwcore/Runtime.h"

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

std::string loadInRuntime(jsi::Runtime& rt, LoadState& state,
                          const std::string& widgetName,
                          const std::string& context, int deadlineMs) {
  auto load = rt.global().getProperty(rt, "__RNW_LOAD");
  if (!load.isObject() || !load.getObject(rt).isFunction(rt)) return {};

  auto result = load.getObject(rt).getFunction(rt).call(
      rt, jsi::String::createFromUtf8(rt, widgetName.empty() ? "default" : widgetName),
      jsi::String::createFromUtf8(rt, context.empty() ? "{}" : context));
  if (result.isObject() && result.getObject(rt).hasProperty(rt, "then")) {
    auto promise = result.getObject(rt);
    pumpStringPromise(rt, promise, state, deadlineMs, "non-string load",
                      "load rejected");
  }
  return state.loadResult ? extractLoadData(rt, *state.loadResult) : "";
}

void renderInRuntime(jsi::Runtime& rt, Logger& logger, RenderResult& result,
                     const RenderOpts& opts, const std::string& props,
                     const std::string& storage,
                     const std::optional<std::string>& data) {
  auto render = rt.global().getProperty(rt, "__RNW_WIDGET_RENDER");
  if (!render.isObject() || !render.getObject(rt).isFunction(rt)) {
    result.ok = false;
    result.error = "Bundle did not define __RNW_WIDGET_RENDER.";
    if (!data) result.error += " Did the entry call registerWidget()?";
    result.treeJson = errorCardJson(result.error);
    return;
  }

  auto entry = render.getObject(rt).getFunction(rt);
  auto propsJson = jsi::String::createFromUtf8(rt, props.empty() ? "{}" : props);
  auto storageJson = jsi::String::createFromUtf8(rt, storage.empty() ? "{}" : storage);
  RenderOpts safeOpts = opts;
  safeOpts.configJson = sanitizeConfigJson(rt, opts.configJson);

  auto renderPass = [&](const std::string& json) -> std::string {
    auto optionsJson = jsi::String::createFromUtf8(rt, json);
    // A loader render always supplies the fourth argument, even on failure.
    auto output = data
        ? entry.call(rt, propsJson, optionsJson, storageJson,
                     jsi::String::createFromUtf8(rt, *data))
        : entry.call(rt, propsJson, optionsJson, storageJson);
    rt.drainMicrotasks(kMicrotaskBudget);
    if (!output.isString()) {
      result.ok = false;
      result.error = "__RNW_WIDGET_RENDER did not return a string";
      return errorCardJson(result.error);
    }
    result.error = readLastRenderError(rt);
    result.ok = result.error.empty();
    return output.getString(rt).utf8(rt);
  };

  if (!safeOpts.sizes.empty()) {
    result.sizeTrees.reserve(safeOpts.sizes.size());
    for (const auto& size : safeOpts.sizes) {
      const auto& family = size.family.empty() ? safeOpts.family : size.family;
      result.sizeTrees.push_back(renderPass(safeOpts.toJsonForVariant(
          size.width, size.height, family, safeOpts.colorScheme)));
      if (!result.ok) break;
    }
    // The default tree is the first size on success, or the failed size's card.
    result.treeJson = result.ok ? result.sizeTrees.front() : result.sizeTrees.back();
  } else if (safeOpts.renderBothColorSchemes) {
    result.treeJson = renderPass(safeOpts.toJsonWithColorScheme("light"));
    if (result.ok) {
      result.darkTreeJson = renderPass(safeOpts.toJsonWithColorScheme("dark"));
    }
  } else {
    result.treeJson = renderPass(safeOpts.toJson());
  }
  logger.mark("after-render");
  result.policyJson = readPolicyInRuntime(rt, opts.widgetName);
  logger.mark("after-policy");
}

}  // namespace

RenderResult Dispatcher::runRender(const std::string& props, const RenderOpts& opts,
                                    const std::string& storage,
                                    const std::string* context, int deadlineMs) {
  GateGuard gate{host_.gate};
  RenderResult result;
  if (!bundle_) {
    result.ok = false;
    result.error = "could not open widget bundle";
    result.treeJson = errorCardJson(result.error);
    return result;
  }

  Logger& logger = *host_.logger;
  try {
    // The cradle tears down pending requests and must die before their state.
    std::optional<LoadState> state;
    if (context) {
      state.emplace();
      state->mbx = std::make_shared<Mailbox>();
    }
    auto cradle = RuntimeCradle::boot(
        bundle_, "widget.bundle.js", host_.vm, logger,
        context ? host_.http : nullptr, state ? &*state : nullptr,
        host_.transport, host_.textMeasurer);
    auto& rt = cradle->rt();

    std::optional<std::string> data;
    if (context) {
      data = loadInRuntime(rt, *state, opts.widgetName, *context, deadlineMs);
      rt.drainMicrotasks(kMicrotaskBudget);
      logger.mark("after-load");
    }
    renderInRuntime(rt, logger, result, opts, props, storage, data);
    return result;
  } catch (const jsi::JSError& error) {
    result.error = "JS error: " + error.getMessage();
    logger.log(Logger::Level::Error, (context ? "loadAndRender " : "") + result.error);
  } catch (const std::exception& error) {
    result.error = std::string("Native error: ") + error.what();
    logger.log(Logger::Level::Error,
               std::string(context ? "loadAndRender native error: " : "native error: ") +
                   error.what());
  } catch (...) {
    result.error = "Unknown native error";
  }
  result.ok = false;
  result.treeJson = errorCardJson(result.error);
  return result;
}

RenderResult Dispatcher::renderWithPolicy(const std::string& props,
                                          const RenderOpts& opts,
                                          const std::string& storage) {
  return runRender(props, opts, storage, nullptr, 0);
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

    auto out = invoke.call(
        rt, jsi::String::createFromUtf8(rt, name),
        jsi::String::createFromUtf8(rt, params.empty() ? "{}" : params),
        jsi::String::createFromUtf8(rt, storage.empty() ? "{}" : storage));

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

RenderResult Dispatcher::loadAndRenderWithPolicy(
    const std::string& props, const RenderOpts& opts, const std::string& storage,
    const std::string& ctxJson, int deadlineMs) {
  return runRender(props, opts, storage, &ctxJson, deadlineMs);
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

}  // namespace rnwcore
