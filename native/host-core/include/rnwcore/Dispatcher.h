// The orchestration core shared by both platform hosts: the render /
// invokeAction / loadAndRender / policy pipelines (build deps ->
// RuntimeCradle::boot -> call the __RNW_* global -> drain -> marshal result /
// error card). Each platform host is a thin shim that implements Logger /
// HttpClient / ConcurrencyGate and bridges its native entry points to a
// Dispatcher method.
//
// Pure jsi/hermes — zero platform bits (no #import, no <jni.h>, no os_log). Every
// platform-specific capability is reached through the injected PlatformHost.

#pragma once

#include <memory>
#include <string>

#include <jsi/jsi.h>

#include "rnwcore/PlatformHost.h"  // PlatformHost / VmConfig / TransportTimeouts

namespace rnwcore {

namespace jsi = facebook::jsi;

// Opts the render/load entries forward (cell size + widget name). width/height
// are emitted as integers; the optional widget name is JSON-escaped.
struct RenderOpts {
  double width = 0;
  double height = 0;
  std::string widgetName;  // optional; omitted from the JSON when empty

  // {"width":W,"height":H[,"widget":"name"]} — integer W/H, escaped name.
  std::string toJson() const;
};

// Inputs are all JSON strings (string-in / string-out ABI). storageJson is the
// persisted WidgetStorage blob in; for actions, the {ok,...,state} envelope
// carries any written state back out (the adapter persists it). The core is
// storage-schema-agnostic — it just threads the blob through.
//
// The bundle is a nullable shared_ptr<const jsi::Buffer>. Each method null-checks
// it once and emits a "could not open" error card so a caller that passes null is
// safe.
class Dispatcher {
 public:
  Dispatcher(std::shared_ptr<const jsi::Buffer> bundle, PlatformHost& host)
      : bundle_(std::move(bundle)), host_(host) {}

  // __RNW_WIDGET_RENDER(props, opts, storage) — sync pure render. Boots a runtime
  // (no http / loadState), calls the global, drains, returns the serialized
  // SerializedNode[] string (or an errorCardJson on any failure). Emits the
  // "after-render" memory mark via the injected Logger.
  std::string render(const std::string& propsJson, const RenderOpts& opts,
                     const std::string& storageJson);

  // __RNW_ACTIONS.invoke(name, params, storage) -> {ok,result|error,state?}.
  // Boots a runtime, calls the invoke fn, drains, returns the envelope string
  // (or actionErrorJson on any failure). Emits the "after-invoke" memory mark.
  std::string invokeAction(const std::string& name, const std::string& paramsJson,
                           const std::string& storageJson);

  // __RNW_LOAD(name, ctx) [async pump to deadline] then __RNW_WIDGET_RENDER with
  // the loaded data as the 4th arg. ONE boot for load + render. MUST be called on
  // a background owner thread (the pump blocks to deadlineMs). Emits the
  // "after-load" + "after-render" memory marks.
  std::string loadAndRender(const std::string& propsJson, const RenderOpts& opts,
                            const std::string& storageJson,
                            const std::string& ctxJson, int deadlineMs);

  // __RNW_WIDGET_POLICY(name) -> RefreshPolicy JSON string. Boots a render-style
  // runtime (no http / loadState — reading the policy registry is a pure,
  // synchronous call), calls the global, drains, and returns the RefreshPolicy
  // JSON verbatim. Emits the "after-policy" memory mark.
  //
  // On any failure (missing global, non-string return, JS/native throw) it
  // returns the conservative default `{"kind":"never"}` so the scheduler simply
  // does not schedule a refresh — a bundle that never declared a policy returns
  // that same shape from getWidgetPolicy, so the failure case is
  // indistinguishable from "no policy declared" and never crashes the host.
  std::string policy(const std::string& widgetName);

 private:
  // RAII gate guard. host_.gate is nullptr on Android (no cap) and the
  // process-wide dispatch_semaphore(1) on iOS (the ~30MB extension can hold one
  // runtime). Acquired around the WHOLE method body so it covers the boot AND the
  // RuntimeCradle teardown (whose ordered shutdown still needs the live runtime).
  struct GateGuard {
    ConcurrencyGate* g;
    explicit GateGuard(ConcurrencyGate* gate) : g(gate) {
      if (g) g->acquire();
    }
    ~GateGuard() {
      if (g) g->release();
    }
    GateGuard(const GateGuard&) = delete;
    GateGuard& operator=(const GateGuard&) = delete;
  };

  std::shared_ptr<const jsi::Buffer> bundle_;
  PlatformHost& host_;
};

// Fallback used only for the C++ `dl ? dl : kDefaultDeadlineMs` default. The
// deadlines that actually reach the pump are decided by the Swift / Kotlin
// callers.
constexpr int kDefaultDeadlineMs = 12000;

}  // namespace rnwcore
