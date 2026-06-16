// Orchestration cores for the render / invokeAction / loadAndRender pipelines.
// Platform log sinks on the catch paths route through the injected Logger; the
// returned JSON is identical across platforms.

#include "rnwcore/Dispatcher.h"

#include <utility>
#include <vector>

#include "rnwcore/AsyncPump.h"  // LoadState / Mailbox / pumpLoad / extractLoadData
#include "rnwcore/Errors.h"     // jsonEscape / errorCardJson / actionErrorJson
#include "rnwcore/Runtime.h"    // RuntimeCradle

namespace rnwcore {

// {"width":W,"height":H[,"widget":"name"]} with integer W/H and escaped name
// when present.
std::string RenderOpts::toJson() const {
  std::string out = "{\"width\":" + std::to_string((int)width) +
                    ",\"height\":" + std::to_string((int)height);
  if (!widgetName.empty()) {
    out += ",\"widget\":\"" + jsonEscape(widgetName) + "\"";
  }
  out += "}";
  return out;
}

// Boots a runtime (no http / loadState), calls __RNW_WIDGET_RENDER(props, opts,
// storage), drains, and returns the serialized tree string.
std::string Dispatcher::render(const std::string& props, const RenderOpts& opts,
                               const std::string& storage) {
  GateGuard gate{host_.gate};  // all boots are gated, not just load

  const std::string optsJson = opts.toJson();

  try {
    auto cradle = RuntimeCradle::boot(bundle_, "widget.bundle.js", host_.vm,
                                      *host_.logger);
    jsi::Runtime& rt = cradle->rt();

    jsi::Value entryVal = rt.global().getProperty(rt, "__RNW_WIDGET_RENDER");
    if (!entryVal.isObject() || !entryVal.getObject(rt).isFunction(rt)) {
      return errorCardJson(
          "Bundle did not define __RNW_WIDGET_RENDER. Did the entry call "
          "registerWidget()?");
    }
    jsi::Function entry = entryVal.getObject(rt).getFunction(rt);

    std::vector<jsi::Value> callArgs;
    callArgs.emplace_back(
        jsi::String::createFromUtf8(rt, props.empty() ? "{}" : props));
    callArgs.emplace_back(jsi::String::createFromUtf8(rt, optsJson));
    callArgs.emplace_back(
        jsi::String::createFromUtf8(rt, storage.empty() ? "{}" : storage));
    // Bind to a const Value* so the (const Value*, size_t) overload wins over the
    // variadic call(Runtime&, Args&&...) template (which would try to make a
    // Value out of the pointer/count).
    const jsi::Value* argsPtr = callArgs.data();
    jsi::Value out = entry.call(rt, argsPtr, callArgs.size());
    rt.drainMicrotasks();
    host_.logger->mark("after-render");  // render is the memory high-water mark

    return out.isString()
               ? out.getString(rt).utf8(rt)
               : errorCardJson("__RNW_WIDGET_RENDER did not return a string");
  } catch (const jsi::JSError& e) {
    host_.logger->log(Logger::Level::Error, "JS error: " + e.getMessage());
    return errorCardJson(std::string("JS error: ") + e.getMessage());
  } catch (const std::exception& e) {
    host_.logger->log(Logger::Level::Error,
                      std::string("native error: ") + e.what());
    return errorCardJson(std::string("Native error: ") + e.what());
  } catch (...) {
    return errorCardJson("Unknown native error");
  }
}

// Boots a runtime (no http / loadState), calls __RNW_ACTIONS.invoke(name,
// params, storage), drains, and returns the {ok,...} envelope string.
std::string Dispatcher::invokeAction(const std::string& name,
                                     const std::string& params,
                                     const std::string& storage) {
  GateGuard gate{host_.gate};

  try {
    auto cradle = RuntimeCradle::boot(bundle_, "widget.bundle.js", host_.vm,
                                      *host_.logger);
    jsi::Runtime& rt = cradle->rt();

    jsi::Value actionsVal = rt.global().getProperty(rt, "__RNW_ACTIONS");
    jsi::Value invokeVal = actionsVal.isObject()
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
    // Drain so any microtask work the handler scheduled completes before we
    // discard the runtime.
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

// Boots once, runs the async data loader (pumping fetch completions on this
// owner thread to the deadline), then runs the synchronous render with the
// loaded data injected as the 4th `data` arg. Must be called OFF the main thread
// because the pump blocks with a deadline. The gate caps live runtimes (iOS
// only; Android passes nullptr).
std::string Dispatcher::loadAndRender(const std::string& props,
                                      const RenderOpts& opts,
                                      const std::string& storage,
                                      const std::string& ctxJson,
                                      int deadlineMs) {
  // Process-wide runtime cap. RAII guard so the gate is always released, and
  // released AFTER the RuntimeCradle below is destroyed (its ordered teardown
  // still needs the live runtime). Declared first so it is destroyed last. On
  // Android host_.gate is nullptr, so this is a no-op.
  GateGuard gate{host_.gate};

  const std::string optsJson = opts.toJson();

  // Bounded transport timeouts derived from the pump deadline (resource < dl).
  const TransportTimeouts transport = host_.transport;

  // Owner-thread-only load state plus the cross-thread mailbox (shared_ptr so it
  // outlives the runtime). Declared before the cradle so it outlives it: the
  // cradle's dtor reads st through its stored LoadState*.
  LoadState st;
  st.mbx = std::make_shared<Mailbox>();

  // Platform HTTP transport (NSURLSession / OkHttp), already configured by the
  // adapter with the bounded timeouts.
  HttpClient* http = host_.http;

  Logger& logger = *host_.logger;

  // The cradle owns the runtime and runs the ordered teardown in its dtor (mark
  // mailbox dead -> http->cancelAll() -> resolve+drain remaining pendings with
  // the timeout envelope -> pendings.clear() while the VM is alive -> reset the
  // VM). Declared last (after st) so it is destroyed first, before st and the
  // gate.
  std::unique_ptr<RuntimeCradle> cradle;

  try {
    // boot installs __RNW_FETCH over the injected HttpClient before eval
    // (polyfills.ts gates the `fetch` polyfill on __RNW_FETCH). host_.vm carries
    // the load-path heap policy the adapter set.
    cradle = RuntimeCradle::boot(bundle_, "widget.bundle.js", host_.vm, logger,
                                 http, &st, transport);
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
        auto onSettle = jsi::Function::createFromHostFunction(
            rt, jsi::PropNameID::forAscii(rt, "onSettle"), 1,
            [&st](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* a,
                  size_t c) -> jsi::Value {
              st.settled = true;
              st.loadResult =
                  (c >= 1 && a[0].isString())
                      ? a[0].getString(rt).utf8(rt)
                      : std::string("{\"ok\":false,\"error\":\"non-string load\"}");
              return jsi::Value::undefined();
            });
        auto onErr = jsi::Function::createFromHostFunction(
            rt, jsi::PropNameID::forAscii(rt, "onErr"), 1,
            [&st](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* a,
                  size_t c) -> jsi::Value {
              st.settled = true;
              std::string m = "load rejected";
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
      if (st.loadResult) dataJson = extractLoadData(rt, st.loadResult.value());
    }

    // Reclaim load/parse transients before render allocates the tree.
    rt.drainMicrotasks(kMicrotaskBudget);
    logger.mark("after-load");

    jsi::Value entryVal = rt.global().getProperty(rt, "__RNW_WIDGET_RENDER");
    if (!entryVal.isObject() || !entryVal.getObject(rt).isFunction(rt)) {
      return errorCardJson("Bundle did not define __RNW_WIDGET_RENDER.");
    }
    jsi::Function entry = entryVal.getObject(rt).getFunction(rt);
    std::vector<jsi::Value> callArgs;
    callArgs.emplace_back(
        jsi::String::createFromUtf8(rt, props.empty() ? "{}" : props));
    callArgs.emplace_back(jsi::String::createFromUtf8(rt, optsJson));
    callArgs.emplace_back(
        jsi::String::createFromUtf8(rt, storage.empty() ? "{}" : storage));
    // 4th `data` arg: "" => renderRegisteredWidget treats it as no data.
    callArgs.emplace_back(jsi::String::createFromUtf8(rt, dataJson));
    const jsi::Value* argsPtr = callArgs.data();
    jsi::Value out = entry.call(rt, argsPtr, callArgs.size());
    rt.drainMicrotasks(kMicrotaskBudget);
    logger.mark("after-render");
    return out.isString()
               ? out.getString(rt).utf8(rt)
               : errorCardJson("__RNW_WIDGET_RENDER did not return a string");
  } catch (const jsi::JSError& e) {
    logger.log(Logger::Level::Error, "loadAndRender JS error: " + e.getMessage());
    return errorCardJson(std::string("JS error: ") + e.getMessage());
  } catch (const std::exception& e) {
    logger.log(Logger::Level::Error,
               std::string("loadAndRender native error: ") + e.what());
    return errorCardJson(std::string("Native error: ") + e.what());
  } catch (...) {
    return errorCardJson("Unknown native error");
  }
}

// Boots a render-style runtime (no http / loadState, since reading the policy
// registry is a pure synchronous call), calls __RNW_WIDGET_POLICY(name), drains,
// and returns the RefreshPolicy JSON string. On any failure path returns the
// conservative default {"kind":"never"}: getWidgetPolicy already returns that
// JSON for an unregistered policy, so a host failure is indistinguishable from
// "no policy" and the scheduler simply schedules nothing.
std::string Dispatcher::policy(const std::string& widgetName) {
  GateGuard gate{host_.gate};  // all boots are gated, not just load

  // Conservative fallback for every error path (missing global, non-string
  // return, JS/native throw). Matches getWidgetPolicy's default JSON exactly.
  static const char* kNeverPolicy = "{\"kind\":\"never\"}";

  try {
    auto cradle = RuntimeCradle::boot(bundle_, "widget.bundle.js", host_.vm,
                                      *host_.logger);
    jsi::Runtime& rt = cradle->rt();

    jsi::Value policyVal = rt.global().getProperty(rt, "__RNW_WIDGET_POLICY");
    if (!policyVal.isObject() || !policyVal.getObject(rt).isFunction(rt)) {
      // Bundle did not install __RNW_WIDGET_POLICY (no headless import). Treat as
      // "never" so the scheduler does nothing.
      return kNeverPolicy;
    }
    jsi::Function policyFn = policyVal.getObject(rt).getFunction(rt);

    jsi::Value out = policyFn.call(
        rt, jsi::String::createFromUtf8(
                rt, widgetName.empty() ? "default" : widgetName));
    // Drain so any microtask work (none expected — the call is sync) settles
    // before we discard the runtime, mirroring render/invoke.
    rt.drainMicrotasks();
    host_.logger->mark("after-policy");

    return out.isString() ? out.getString(rt).utf8(rt) : kNeverPolicy;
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
