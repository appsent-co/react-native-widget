#include "rnwcore/Runtime.h"

#include <stdexcept>

#include <hermes/hermes.h>
#include <jsi/jsi.h>

#include "rnwcore/AsyncPump.h"    // LoadState / Mailbox / Pending / kMicrotaskBudget
#include "rnwcore/HostGlobals.h"  // installConsole / installScheduling / installFetch
#include "rnwcore/Yoga.h"         // installYogaLayout

namespace rnwcore {

namespace {

bool isHermesBytecode(const jsi::Buffer& buf) {
  if (buf.size() < 4) return false;
  const uint8_t* d = buf.data();
  return d[0] == 0xc6 && d[1] == 0x1f && d[2] == 0xbc && d[3] == 0x03;
}

}  // namespace

std::unique_ptr<RuntimeCradle> RuntimeCradle::boot(
    std::shared_ptr<const jsi::Buffer> buffer, const char* sourceURL,
    const VmConfig& vm, Logger& logger, HttpClient* http,
    LoadState* loadState, const TransportTimeouts& transport,
    TextMeasurer* textMeasurer) {
  if (!buffer || buffer->size() == 0) {
    throw std::runtime_error("empty or null widget bundle buffer");
  }
  if (vm.bytecodeOnly && !isHermesBytecode(*buffer)) {
    throw std::runtime_error(
        "bytecodeOnly runtime refused non-HBC widget bundle");
  }
  logger.mark("before-boot");

  // Apply each heap bound only when nonzero, so VmConfig{} leaves Hermes'
  // defaults untouched. A one-shot widget render touches a few MB; the default
  // 32MB GC init reservation alone can approach the ~30MB iOS widget cap, so
  // iOS starts tiny (2MB init / 16MB max) and lets Hades grow on demand.
  auto gc = ::hermes::vm::GCConfig::Builder();
  if (vm.initHeapBytes) gc.withInitHeapSize(vm.initHeapBytes);
  if (vm.maxHeapBytes) gc.withMaxHeapSize(vm.maxHeapBytes);

  auto config = ::hermes::vm::RuntimeConfig::Builder()
                    .withMicrotaskQueue(true)
                    .withGCConfig(gc.build())
                    .build();

  std::unique_ptr<jsi::Runtime> runtime =
      facebook::hermes::makeHermesRuntime(config);
  jsi::Runtime& rt = *runtime;

  // Pure JSI host-global installers, safe on the lean VM.
  installConsole(rt, logger);
  installScheduling(rt);
  installYogaLayout(rt, textMeasurer);

  // __RNW_FETCH must be installed before eval, since the JS `fetch` polyfill
  // gates on it. The fetch transport is only wired for the load path (both http
  // and loadState non-null); render/invoke leave fetch uninstalled, and the dtor
  // takes its simple branch.
  if (http && loadState) {
    installFetch(rt, *loadState, *http, transport);
  }

  // Hermes auto-detects source vs. bytecode from the buffer's magic header, so
  // this serves both JS source and precompiled .hbc. Drain once so module-init
  // work (registerWidget / defineAction side effects) settles.
  rt.evaluateJavaScript(std::move(buffer), sourceURL);
  rt.drainMicrotasks();
  logger.mark("after-eval");

  return std::unique_ptr<RuntimeCradle>(
      new RuntimeCradle(std::move(runtime), loadState, http));
}

RuntimeCradle::~RuntimeCradle() {
  // Render / invoke case: loadState_ == nullptr, so teardown is simply dropping
  // the runtime.
  if (loadState_ == nullptr) {
    runtime_.reset();
    return;
  }

  // Load path: this teardown ORDER is load-bearing — any reordering reintroduces
  // a use-after-free or a lost-wakeup / late-completion race.
  LoadState& st = *loadState_;

  // 1. Mark tearing down so any in-flight __RNW_FETCH host fn returns the
  //    "shutting down" envelope instead of starting a new request.
  st.tearingDown = true;

  // 2. Make the mailbox dead under its own lock so an HTTP completion racing
  //    teardown (on an arbitrary thread) writes into valid memory and is dropped
  //    (Mailbox::deliver checks `alive`). The mailbox is shared_ptr-held by the
  //    transport, so it outlives this runtime.
  if (st.mbx) {
    std::lock_guard<std::mutex> lk(st.mbx->mtx);
    st.mbx->alive = false;
    st.mbx->shuttingDown = true;
  }

  // 3. Cancel all in-flight transport requests (owner thread, per the HttpClient
  //    contract). Async — late completions after this are harmless no-ops
  //    because the mailbox is already !alive.
  if (http_) {
    http_->cancelAll();
  }

  // 4. Resolve every remaining pending with the timeout envelope and drain, so
  //    no JS Promise is left dangling and any reaction runs WHILE the VM is
  //    still alive. (We resolve, never reject — the JS fetch polyfill maps
  //    ok:false to a thrown Error; the loader's try/catch is the single error
  //    route.) Guarded by try/catch so a JS throw here can't escape the dtor.
  if (runtime_ && !st.pendings.empty()) {
    jsi::Runtime& rt = *runtime_;
    for (auto& kv : st.pendings) {
      try {
        kv.second.resolve.call(
            rt, jsi::String::createFromUtf8(
                    rt, "{\"ok\":false,\"error\":\"timeout\"}"));
      } catch (...) {
      }
    }
    try {
      rt.drainMicrotasks(kMicrotaskBudget);
    } catch (...) {
    }
  }

  // 5. Release the jsi::Functions held in pendings WHILE THE VM IS ALIVE. A
  //    jsi::Function holds a pointer into the runtime; freeing them after
  //    runtime_.reset() is UB. This MUST precede step 6.
  st.pendings.clear();

  // 6. Destroy the VM, now that no jsi::Function references it.
  runtime_.reset();
}

}  // namespace rnwcore
