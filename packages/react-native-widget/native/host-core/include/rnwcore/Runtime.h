#pragma once

#include <memory>

#include <jsi/jsi.h>

#include "rnwcore/PlatformHost.h"  // rnwcore::VmConfig / Logger / HttpClient

namespace rnwcore {

namespace jsi = facebook::jsi;

// Defined in AsyncPump.h.
struct LoadState;

// INVARIANT: constructed, used, and destroyed on ONE owner thread; every jsi
// call goes through rt(). Non-copyable.
class RuntimeCradle {
 public:
  // Hermes detects JS or bytecode from the buffer. Loaders and actions
  // supply http and loadState to install fetch before evaluating the bundle.
  static std::unique_ptr<RuntimeCradle> boot(
      std::shared_ptr<const jsi::Buffer> buffer, const char* sourceURL,
      const VmConfig& vm, Logger& logger,
      HttpClient* http = nullptr,        // nullptr => no __RNW_FETCH installed
      LoadState* loadState = nullptr,    // nullptr unless async fetch enabled
      const TransportTimeouts& transport = TransportTimeouts{},
      TextMeasurer* textMeasurer = nullptr);

  jsi::Runtime& rt() { return *runtime_; }

  // Borrowed loadState and http must outlive teardown. Pending JSI handles
  // are released before destroying the VM.
  ~RuntimeCradle();

  RuntimeCradle(const RuntimeCradle&) = delete;
  RuntimeCradle& operator=(const RuntimeCradle&) = delete;

 private:
  RuntimeCradle(std::unique_ptr<jsi::Runtime> rt, LoadState* state, HttpClient* http)
      : runtime_(std::move(rt)), loadState_(state), http_(http) {}

  std::unique_ptr<jsi::Runtime> runtime_;
  LoadState* loadState_ = nullptr;
  HttpClient* http_ = nullptr;
};

}  // namespace rnwcore
