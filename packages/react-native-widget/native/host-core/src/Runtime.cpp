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
  installWidgetBridge(rt);
  installConsole(rt, logger);
  installScheduling(rt);
  installYogaLayout(rt, textMeasurer);

  // Install fetch before bundle evaluation so loaders and actions can await it.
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
  if (!loadState_) return;

  // Refuse new requests and close the mailbox before cancelling. Late HTTP
  // completions still own the mailbox and can safely discard their payload.
  LoadState& state = *loadState_;
  state.tearingDown = true;
  {
    std::lock_guard<std::mutex> lock(state.mailbox->mtx);
    state.mailbox->alive = false;
    state.mailbox->shuttingDown = true;
  }
  if (http_) http_->cancelAll();

  // Resolve remaining fetches as timeouts while the VM can run reactions.
  // Exceptions from user code must not escape the destructor.
  if (runtime_ && !state.pendings.empty()) {
    jsi::Runtime& rt = *runtime_;
    for (auto& kv : state.pendings) {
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

  // These JSI handles must be destroyed before the runtime member.
  state.pendings.clear();
}

}  // namespace rnwcore
