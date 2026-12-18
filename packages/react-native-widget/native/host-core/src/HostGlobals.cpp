#include "rnwcore/HostGlobals.h"

#include <string>

#include "rnwcore/AsyncPump.h"  // LoadState / Pending / Mailbox / kFetchBudget…

namespace rnwcore {

// Build globalThis.console through the JSI API rather than evaluating a source
// snippet: a lean (compiler-stripped) Hermes VM cannot compile JS source, so
// every global must be installed via JSI or shipped as bytecode. This provides a
// console that routes to the Logger while the bytecode bundle initializes.
void installConsole(jsi::Runtime& rt, Logger& logger) {
  Logger* loggerPtr = &logger;

  auto logFn = jsi::Function::createFromHostFunction(
      rt, jsi::PropNameID::forAscii(rt, "__RNW_log"), 2,
      [loggerPtr](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args,
                  size_t count) -> jsi::Value {
        if (count < 2 || !args[0].isString() || !args[1].isString()) {
          return jsi::Value::undefined();
        }
        const std::string level = args[0].getString(rt).utf8(rt);
        const std::string message = args[1].getString(rt).utf8(rt);
        Logger::Level lvl = Logger::Level::Info;
        if (level == "warn") {
          lvl = Logger::Level::Warn;
        } else if (level == "error") {
          lvl = Logger::Level::Error;
        }
        loggerPtr->log(lvl, message);
        return jsi::Value::undefined();
      });
  rt.global().setProperty(rt, "__RNW_log", logFn);

  // console.log/info -> Info/Log, warn -> Warn, error -> Error.
  auto makeLevel = [loggerPtr](jsi::Runtime& rt, const char* level,
                               Logger::Level lvl) -> jsi::Function {
    return jsi::Function::createFromHostFunction(
        rt, jsi::PropNameID::forAscii(rt, level), 1,
        [loggerPtr, lvl, name = std::string(level)](
            jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args,
            size_t count) -> jsi::Value {
          std::string msg;
          if (count >= 1) {
            msg = args[0].isString() ? args[0].getString(rt).utf8(rt)
                                     : args[0].toString(rt).utf8(rt);
          }
          loggerPtr->log(lvl, msg);
          return jsi::Value::undefined();
        });
  };
  jsi::Object console(rt);
  console.setProperty(rt, "log", makeLevel(rt, "log", Logger::Level::Log));
  console.setProperty(rt, "info", makeLevel(rt, "info", Logger::Level::Info));
  console.setProperty(rt, "warn", makeLevel(rt, "warn", Logger::Level::Warn));
  console.setProperty(rt, "error", makeLevel(rt, "error", Logger::Level::Error));
  rt.global().setProperty(rt, "console", console);
}

// Hermes' withMicrotaskQueue powers Promises/drainMicrotasks but exposes no
// global `queueMicrotask`, and a bare runtime has no timers. queueMicrotask/
// setTimeout enqueue onto Hermes' own microtask queue via Promise.resolve()
// .then(cb). Promise is a VM intrinsic (not part of the compiler), so it is
// present on a lean VM. The widget render is a synchronous one-shot, so
// setTimeout ignores its delay and setInterval is a no-op.
void installScheduling(jsi::Runtime& rt) {
  auto enqueueMicrotask = [](jsi::Runtime& rt, const jsi::Value& cb) {
    if (!cb.isObject() || !cb.getObject(rt).isFunction(rt)) return;
    jsi::Object promiseCtor = rt.global().getPropertyAsObject(rt, "Promise");
    jsi::Function resolve = promiseCtor.getPropertyAsFunction(rt, "resolve");
    jsi::Value p = resolve.callWithThis(rt, promiseCtor);
    jsi::Object pObj = p.asObject(rt);
    jsi::Function then = pObj.getPropertyAsFunction(rt, "then");
    then.callWithThis(rt, pObj, cb);
  };

  rt.global().setProperty(
      rt, "queueMicrotask",
      jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forAscii(rt, "queueMicrotask"), 1,
          [enqueueMicrotask](jsi::Runtime& rt, const jsi::Value&,
                             const jsi::Value* args,
                             size_t count) -> jsi::Value {
            if (count >= 1) enqueueMicrotask(rt, args[0]);
            return jsi::Value::undefined();
          }));

  rt.global().setProperty(
      rt, "setTimeout",
      jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forAscii(rt, "setTimeout"), 2,
          [enqueueMicrotask](jsi::Runtime& rt, const jsi::Value&,
                             const jsi::Value* args,
                             size_t count) -> jsi::Value {
            if (count >= 1) enqueueMicrotask(rt, args[0]);
            return jsi::Value(1);  // dummy timer id
          }));

  rt.global().setProperty(
      rt, "clearTimeout",
      jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forAscii(rt, "clearTimeout"), 1,
          [](jsi::Runtime&, const jsi::Value&, const jsi::Value*,
             size_t) -> jsi::Value { return jsi::Value::undefined(); }));
  rt.global().setProperty(
      rt, "clearInterval",
      jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forAscii(rt, "clearInterval"), 1,
          [](jsi::Runtime&, const jsi::Value&, const jsi::Value*,
             size_t) -> jsi::Value { return jsi::Value::undefined(); }));
  rt.global().setProperty(
      rt, "setInterval",
      jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forAscii(rt, "setInterval"), 2,
          [](jsi::Runtime&, const jsi::Value&, const jsi::Value*,
             size_t) -> jsi::Value { return jsi::Value(0); }));
}

// __RNW_FETCH async fetch transport seam.

namespace {

// Build a resolved Promise of the given envelope JSON (early-return paths). The
// JS fetch polyfill Promise.resolve()s the __RNW_FETCH result either way, so a
// pre-resolved Promise<string> is indistinguishable from the async path.
jsi::Value resolvedEnvelope(jsi::Runtime& rt, const char* envelope) {
  jsi::Object promiseCtor = rt.global().getPropertyAsObject(rt, "Promise");
  jsi::Function resolve = promiseCtor.getPropertyAsFunction(rt, "resolve");
  return resolve.callWithThis(rt, promiseCtor,
                              jsi::String::createFromUtf8(rt, envelope));
}

}  // namespace

void installFetch(jsi::Runtime& rt, LoadState& loadState, HttpClient& http,
                  const TransportTimeouts& transport) {
  (void)transport;  // the adapter has already applied the bounded timeouts to
                    // its session/client; accepted only to fix the seam shape.
  LoadState* st = &loadState;
  HttpClient* httpPtr = &http;

  auto fn = jsi::Function::createFromHostFunction(
      rt, jsi::PropNameID::forAscii(rt, "__RNW_FETCH"), 2,
      [st, httpPtr](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args,
                    size_t count) -> jsi::Value {
        if (count < 1 || !args[0].isString())
          return resolvedEnvelope(rt, "{\"ok\":false,\"error\":\"bad url\"}");
        std::string url = args[0].getString(rt).utf8(rt);
        std::string opts = (count >= 2 && args[1].isString())
                               ? args[1].getString(rt).utf8(rt)
                               : "{}";
        if (st->tearingDown)
          return resolvedEnvelope(rt,
                                  "{\"ok\":false,\"error\":\"shutting down\"}");
        if (++st->fetchCount > kFetchBudget)
          return resolvedEnvelope(
              rt, "{\"ok\":false,\"error\":\"fetch budget exceeded\"}");
        if (st->inFlight >= kMaxConcurrent)
          return resolvedEnvelope(
              rt, "{\"ok\":false,\"error\":\"too many concurrent requests\"}");
        uint64_t id = st->nextLocalId++;
        auto executor = jsi::Function::createFromHostFunction(
            rt, jsi::PropNameID::forAscii(rt, "exec"), 2,
            [st, id](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* a,
                     size_t c) -> jsi::Value {
              if (c >= 2 && a[0].isObject() && a[0].getObject(rt).isFunction(rt) &&
                  a[1].isObject() && a[1].getObject(rt).isFunction(rt)) {
                st->pendings.emplace(
                    id, Pending{a[0].getObject(rt).getFunction(rt),
                                a[1].getObject(rt).getFunction(rt)});
              }
              return jsi::Value::undefined();
            });
        jsi::Function promiseCtor =
            rt.global().getPropertyAsFunction(rt, "Promise");
        jsi::Value promise = promiseCtor.callAsConstructor(rt, executor);
        if (st->pendings.find(id) == st->pendings.end())
          return resolvedEnvelope(
              rt, "{\"ok\":false,\"error\":\"promise init failed\"}");
        st->inFlight++;
        // The completion (any HTTP thread) pushes FetchEnvelope::toJson() into
        // st->mbx via Mailbox::deliver — POD-only, never JSI. start() must run on
        // the owner thread; we are inside the __RNW_FETCH host fn, so we are.
        httpPtr->start(id, url, opts, st->mbx);
        return promise;
      });
  rt.global().setProperty(rt, "__RNW_FETCH", fn);
}

}  // namespace rnwcore
