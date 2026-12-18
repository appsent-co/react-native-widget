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
#include <vector>

#include <jsi/jsi.h>

#include "rnwcore/PlatformHost.h"  // PlatformHost / VmConfig / TransportTimeouts

namespace rnwcore {

namespace jsi = facebook::jsi;

// Fallback used only for the C++ `dl ? dl : kDefaultDeadlineMs` default. The
// deadlines that actually reach the pump are decided by the Swift / Kotlin
// callers.
constexpr int kDefaultDeadlineMs = 12000;
constexpr int kDefaultActionDeadlineMs = 8000;

// One responsive size variant (e.g. Android OPTION_APPWIDGET_SIZES portrait +
// landscape / folded + unfolded) rendered inside a SINGLE Hermes boot.
struct RenderSizeVariant {
  double width = 0;
  double height = 0;
  std::string family;
};

// Opts the render/load entries forward (cell size + widget name + appearance /
// text scale + family + per-instance configuration). width/height are emitted
// as integers; optional fields are omitted when empty / <= 0 so callers not
// using them keep the compact shape.
struct RenderOpts {
  double width = 0;
  double height = 0;
  std::string widgetName;   // optional; omitted from the JSON when empty
  std::string colorScheme;  // optional ("light" | "dark"); omitted when empty
  double fontScale = 0.0;   // optional (> 0); omitted when <= 0
  // When true (used by iOS WidgetKit), render BOTH "light" (`treeJson`) and
  // "dark" (`darkTreeJson`) inside the SAME single Hermes boot so SwiftUI can
  // archive both appearances for instant Light <-> Dark switching.
  bool renderBothColorSchemes = false;
  std::string family;       // optional ("systemSmall", "systemMedium", ...); omitted when empty
  std::string configJson;   // optional JSON object string ("{...}"); omitted when empty
  // Optional multi-size batch (used by Android OPTION_APPWIDGET_SIZES): renders
  // every requested size variant in ONE Hermes boot (and ONE loader fetch).
  std::vector<RenderSizeVariant> sizes;

  // {"width":W,"height":H[,"widget":"name"][,"colorScheme":"dark"][,"fontScale":1.2][,"family":"systemMedium"][,"config":{...}]}
  std::string toJson() const;
  std::string toJsonWithColorScheme(const std::string& schemeOverride) const;
  std::string toJsonForVariant(double variantWidth, double variantHeight,
                               const std::string& variantFamily,
                               const std::string& schemeOverride) const;
};

// Result of a single-boot render (+ policy read). Eliminates the second Hermes
// boot previously needed to read __RNW_WIDGET_POLICY, and carries structured
// success/error metadata so production native hosts can substitute a
// last-known-good (LKG) snapshot and invoke their error hook.
struct RenderResult {
  std::string treeJson;
  std::string darkTreeJson;  // populated when opts.renderBothColorSchemes == true
  std::vector<std::string> sizeTrees;  // populated when !opts.sizes.empty()
  std::string policyJson = "{\"kind\":\"never\"}";
  bool ok = true;
  std::string error;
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

  // Single-boot render + policy read: boots ONE Hermes runtime, invokes
  // __RNW_WIDGET_RENDER(props, opts, storage), then reads
  // __RNW_WIDGET_POLICY(widgetName) from the same runtime before teardown.
  // Sets `ok = false` + `error` if JS set `__RNW_LAST_ERROR` or if a native/JS
  // exception occurred.
  RenderResult renderWithPolicy(const std::string& propsJson,
                                const RenderOpts& opts,
                                const std::string& storageJson);

  // __RNW_WIDGET_RENDER(props, opts, storage) — convenience wrapper returning
  // just the serialized tree string.
  std::string render(const std::string& propsJson, const RenderOpts& opts,
                     const std::string& storageJson);

  // __RNW_ACTIONS.invoke(name, params, storage) -> {ok,result|error,state?}.
  // Boots a runtime (with __RNW_FETCH installed when host_.http != nullptr so
  // async actions can `await fetch()`), calls invoke, pumps to deadlineMs if
  // the action returns a Promise, drains, and returns the envelope string.
  std::string invokeAction(const std::string& name, const std::string& paramsJson,
                           const std::string& storageJson,
                           int deadlineMs = kDefaultActionDeadlineMs);

  // Single-boot load + render + policy read: ONE Hermes boot for __RNW_LOAD
  // (pumped to deadlineMs), __RNW_WIDGET_RENDER(props, opts, storage, data),
  // and __RNW_WIDGET_POLICY(widgetName).
  RenderResult loadAndRenderWithPolicy(const std::string& propsJson,
                                       const RenderOpts& opts,
                                       const std::string& storageJson,
                                       const std::string& ctxJson,
                                       int deadlineMs);

  // __RNW_LOAD + __RNW_WIDGET_RENDER convenience wrapper returning just treeJson.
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
  // A non-null context enables the async data pre-pass before rendering.
  RenderResult runRender(const std::string& props, const RenderOpts& opts,
                         const std::string& storage, const std::string* context,
                         int deadlineMs);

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

}  // namespace rnwcore
