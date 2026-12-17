// Owns one jsi::Runtime booted on Hermes: makeHermesRuntime with a microtask
// queue and the VmConfig heap policy, the rnwcore installers, an
// evaluateJavaScript of the bundle buffer, then a single drainMicrotasks.
//
// Pure jsi/hermes — no platform bits (no #import, no <jni.h>, no os_log). The
// Logger seam injects the platform log sink (rnwcore::Logger).

#pragma once

#include <memory>

#include <jsi/jsi.h>

#include "rnwcore/PlatformHost.h"  // rnwcore::VmConfig / Logger / HttpClient

namespace rnwcore {

namespace jsi = facebook::jsi;

// Defined in AsyncPump.h. Non-null only on the load path.
struct LoadState;

// INVARIANT: constructed, used, and destroyed on ONE owner thread; every jsi
// call goes through rt(). Non-copyable.
class RuntimeCradle {
 public:
  // Boot a fresh one-shot Hermes runtime:
  //   makeHermesRuntime(RuntimeConfig.withMicrotaskQueue(true) [+ GCConfig from
  //     vm.initHeapBytes / vm.maxHeapBytes when nonzero])
  //   -> installConsole(rt, logger) + installScheduling(rt) + installYogaLayout(rt)
  //   -> (if http && loadState: installFetch(rt, *loadState, *http, transport)
  //        BEFORE eval — polyfills.ts gates the `fetch` polyfill on __RNW_FETCH)
  //   -> evaluateJavaScript(buffer, sourceURL)
  //   -> drainMicrotasks()  (settles registerWidget / defineAction side effects)
  //
  // `buffer` is the bundle source (JS or .hbc — Hermes auto-detects from the
  // magic header). GCConfig fields are applied ONLY when nonzero, so VmConfig{}
  // (0/0) boots with Hermes defaults only.
  //
  // http / loadState / transport drive the load path's __RNW_FETCH install and
  // the ordered teardown. Passing nullptr for http+loadState skips fetch and
  // takes the simple dtor. `transport` is forwarded to installFetch when the
  // fetch branch is taken; it is ignored otherwise.
  static std::unique_ptr<RuntimeCradle> boot(
      std::shared_ptr<const jsi::Buffer> buffer, const char* sourceURL,
      const VmConfig& vm, Logger& logger,
      HttpClient* http = nullptr,        // nullptr => no __RNW_FETCH installed
      LoadState* loadState = nullptr,    // nullptr unless async fetch enabled
      const TransportTimeouts& transport = TransportTimeouts{},
      TextMeasurer* textMeasurer = nullptr);

  jsi::Runtime& rt() { return *runtime_; }

  // Teardown. When loadState_ == nullptr (the render / invoke case) it is just
  // runtime_.reset().
  //
  // When loadState_ != nullptr (the load path), runs the full ordered shutdown:
  //   1. loadState_->tearingDown = true
  //   2. mailbox: alive=false, shuttingDown=true (under lock)
  //   3. http_->cancelAll()           (async; late completions become no-ops)
  //   4. resolve remaining pendings with {"ok":false,"error":"timeout"} + drain
  //   5. loadState_->pendings.clear() (release jsi::Functions while VM alive)
  //   6. runtime_.reset()             (destroy the VM after pendings empty)
  // Pendings must be cleared before the runtime is reset: a jsi::Function holds
  // a pointer into the runtime, so destroying the runtime first is a use-after-
  // free.
  ~RuntimeCradle();

  RuntimeCradle(const RuntimeCradle&) = delete;
  RuntimeCradle& operator=(const RuntimeCradle&) = delete;

 private:
  RuntimeCradle(std::unique_ptr<jsi::Runtime> rt, LoadState* ls, HttpClient* h)
      : runtime_(std::move(rt)), loadState_(ls), http_(h) {}

  std::unique_ptr<jsi::Runtime> runtime_;
  LoadState* loadState_ = nullptr;  // non-owning; nullptr on render/invoke paths
  HttpClient* http_ = nullptr;      // non-owning; nullptr on render/invoke paths
};

}  // namespace rnwcore
