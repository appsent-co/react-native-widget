#pragma once

#include <memory>

#include <jsi/jsi.h>

#include "rnwcore/PlatformHost.h"  // rnwcore::VmConfig / Logger / HttpClient

namespace rnwcore {

namespace jsi = facebook::jsi;

// Defined in AsyncPump.h.
struct LoadState;

// One boot on the owner thread. Declare the cradle outside the try block:
// caught JSErrors own JSI values and must be destroyed before the VM.
class RuntimeCradle {
 public:
  RuntimeCradle() = default;

  // Hermes detects JS or bytecode from the buffer. Loaders and actions
  // supply http and loadState to install fetch before evaluating the bundle.
  jsi::Runtime& boot(
      std::shared_ptr<const jsi::Buffer> buffer, const char* sourceURL,
      const VmConfig& vm, Logger& logger,
      HttpClient* http = nullptr,        // nullptr => no host.fetch installed
      LoadState* loadState = nullptr,    // nullptr unless async fetch enabled
      const TransportTimeouts& transport = TransportTimeouts{},
      TextMeasurer* textMeasurer = nullptr);

  // Borrowed loadState and http must outlive teardown. Pending JSI handles
  // are released before destroying the VM.
  ~RuntimeCradle();

  RuntimeCradle(const RuntimeCradle&) = delete;
  RuntimeCradle& operator=(const RuntimeCradle&) = delete;

 private:
  std::unique_ptr<jsi::Runtime> runtime_;
  LoadState* loadState_ = nullptr;
  HttpClient* http_ = nullptr;
};

}  // namespace rnwcore
