// rnwcore/PlatformHost.h — the platform-injected interfaces and value structs.
//
// The platform-neutral seam through which everything the core cannot do
// portably is funneled: the core holds a PlatformHost& and makes zero direct
// platform calls (no #import, no <jni.h>, no os_log/NSLog, no __android_log, no
// NSURLSession, no <mach/mach.h>).
//
// Header-only. Depends only on the STL and <jsi/jsi.h> (for jsi::Buffer, the
// bundle-source abstraction referenced by signatures).

#pragma once

#include <cstdint>
#include <memory>
#include <string>
#include <utility>
#include <vector>

#include <jsi/jsi.h>  // only for jsi::Buffer (the bundle source abstraction)

namespace rnwcore {

namespace jsi = facebook::jsi;

// Mailbox: the one cross-thread object the platform fetch transport touches.
// POD-only (mutex/cv/jobs). Held by shared_ptr so it outlives the runtime: a
// late/cancelled HTTP completion pushes into still-valid memory and is dropped
// via `alive`. Defined fully in AsyncPump.h; forward-declared here so the
// transport signature can reference it without pulling in pump internals.
struct Mailbox;

// Logger — the injected log sink. The core's console host-fn and pump error
// paths call this so the core never references os_log/NSLog or __android_log
// directly.
struct Logger {
  enum class Level { Log, Info, Warn, Error };
  virtual ~Logger() = default;
  virtual void log(Level level, const std::string& message) = 0;
  // iOS-only memory instrumentation (physical footprint /
  // os_proc_available_memory). Default no-op so Android pays nothing and the
  // core never #includes <mach/mach.h>. Instrumentation only; see MemoryBudget
  // for the optional gating seam.
  virtual void mark(const char* /*phase*/) {}
};

// FetchEnvelope — the shared response struct and the single JSON writer, so the
// serialized field set is identical on every platform.
//
// Contract: the platform transport parses the raw HTTP response into the fields
// below and hands them to FetchEnvelope::toJson(); the platform never writes the
// JSON itself. The body-cap, content-type gate, and header-lowercasing rules
// are the only things the platform still applies, because they touch native
// stream/response types — but the resulting field set and its serialization are
// fixed here.
struct FetchEnvelope {
  bool ok = false;
  int status = 0;
  std::string statusText;
  std::vector<std::pair<std::string, std::string>>
      headers;          // keys must be lowercased by the caller
  std::string body;
  std::string error;    // set iff !ok

  // Serializes to:
  //   ok  -> {"ok":true,"status":S,"statusText":"T","headers":{...},"body":"..."}
  //   !ok -> {"ok":false,"error":"..."}
  std::string toJson() const;

  // Convenience for the error path so transports don't hand-roll the {ok:false}
  // literal.
  static std::string errorJson(const std::string& message);
};

// HttpClient — the fetch transport seam, unifying NSURLSession (iOS) and the
// OkHttp JNI up-call (Android). The core's fetch host-fn calls start(); the
// platform runs the request off the owner thread and, on completion (any HTTP
// thread), parses the response into a FetchEnvelope, calls toJson(), pushes a
// Job into `mailbox` (POD-only, never JSI), then notifies its cv.
//
// Thread contract (load-bearing, must not be weakened):
//   start() and cancelAll() are always invoked on the owner thread — the same
//   thread that constructed the Dispatcher and the Mailbox — synchronously from
//   the fetch host-fn and from teardown respectively. They are never called
//   from an HTTP/completion thread. Because of this, an adapter may cache a
//   thread-local handle (e.g. the Android adapter caches the owner JNIEnv*,
//   which is thread-local and UB to touch off its thread).
//
// The platform is handed a shared_ptr<Mailbox>, not a token, so iOS can use
// direct capture and Android can keep its request token inside its own
// HttpClient impl rather than in the core.
struct HttpClient {
  virtual ~HttpClient() = default;

  // Owner thread. Fire-and-forget: enqueue the request; deliver the result by
  // pushing Job{reqId, FetchEnvelope::toJson()} into mailbox + cv.notify_all()
  // from whatever thread completes. optsJson = {"method","headers","body?"}.
  virtual void start(uint64_t reqId, const std::string& url,
                     const std::string& optsJson,
                     std::shared_ptr<Mailbox> mailbox) = 0;

  // Owner thread, during teardown. Cancel all in-flight requests for this boot.
  // Late completions after this are harmless no-ops (mailbox->alive is false).
  virtual void cancelAll() = 0;
};

// TransportTimeouts — the timeout knob the HttpClient must honor. The
// Dispatcher derives it from the pump deadline and passes it down.
struct TransportTimeouts {
  int connectTimeoutMs = 5000;
  int requestTimeoutMs = 6000;   // per-request idle/inactivity bound
  int resourceTimeoutMs = 7000;  // whole-call bound; MUST be < pump deadline
  bool waitsForConnectivity = false;

  // Helper: clamp resource/request below a given pump deadline, preserving the
  // deadline > resourceTimeout invariant even when a caller passes a short one.
  static TransportTimeouts boundedBy(int deadlineMs) {
    TransportTimeouts t;
    if (deadlineMs <= 0) return t;
    // Keep the whole-call bound strictly below the deadline. Reserve ~1s (or
    // 10% on short deadlines) so a slow server never outlives the refresh
    // window.
    int slack = deadlineMs / 10;
    if (slack < 1000) slack = 1000;
    int resource = deadlineMs - slack;
    if (resource < 1) resource = 1;
    if (resource < t.resourceTimeoutMs) t.resourceTimeoutMs = resource;
    if (t.requestTimeoutMs > t.resourceTimeoutMs)
      t.requestTimeoutMs = t.resourceTimeoutMs;
    if (t.connectTimeoutMs > t.resourceTimeoutMs)
      t.connectTimeoutMs = t.resourceTimeoutMs;
    return t;
  }
};

// VmConfig — the heap/VM-selection knob each platform fills; bootRuntime applies
// it.
struct VmConfig {
  // 0 => use the Hermes default.
  uint32_t initHeapBytes = 0;  // iOS: 2 << 20
  uint32_t maxHeapBytes = 0;   // iOS: 24/64 << 20 (catchable OOM)
  // When true, bootRuntime inspects the buffer's first bytes for the Hermes
  // bytecode magic and throws BootError before evaluateJavaScript if the buffer
  // is JS source, turning what would otherwise be a deep eval-time throw into an
  // explicit, early, portable refusal.
  bool bytecodeOnly = false;
};

// MemoryBudget — optional gating seam for os_proc_available_memory(). When
// `budget == nullptr` (the default) it influences no control flow. If a platform
// supplies an impl, the Dispatcher consults availableBytes() once before boot
// and returns an error card when it reports a hard-zero / below-floor budget.
// On iOS, os_proc_available_memory() returning 0 signals the extension is over
// its jetsam limit.
struct MemoryBudget {
  virtual ~MemoryBudget() = default;
  // 0 => over-limit / unavailable (the iOS simulator also reports 0). Non-zero
  // => approximate bytes the process may still allocate.
  virtual uint64_t availableBytes() = 0;
};

// ConcurrencyGate — the live-runtime cap. iOS needs a process-wide
// dispatch_semaphore(1) because the memory-constrained extension can't hold two
// runtimes; Android needs none (nullptr => no cap).
struct ConcurrencyGate {
  virtual ~ConcurrencyGate() = default;
  virtual void acquire() = 0;  // blocks; iOS = dispatch_semaphore_wait
  virtual void release() = 0;  // iOS = dispatch_semaphore_signal
};

// TextMeasurer — platform text-measurement seam plugged into Yoga's
// `YGNodeSetMeasureFunc` (CoreText on iOS, StaticLayout on Android). Called
// synchronously on the owner thread during `YGNodeCalculateLayout`.
struct TextMeasureRequest {
  std::string text;
  float fontSize = 14.0f;
  std::string fontWeight;   // e.g. "normal", "bold", "100".."900"
  float lineHeight = 0.0f;  // 0 => platform default
  int numberOfLines = 0;    // 0 => unlimited
  float fontScale = 1.0f;   // Dynamic Type / Android configuration.fontScale
};

struct MeasuredSize {
  float width = 0.0f;
  float height = 0.0f;
};

enum class MeasureMode {
  Undefined = 0,
  Exactly = 1,
  AtMost = 2,
};

struct TextMeasurer {
  virtual ~TextMeasurer() = default;
  virtual MeasuredSize measure(const TextMeasureRequest& req, float width,
                               MeasureMode widthMode, float height,
                               MeasureMode heightMode) = 0;
};

// The aggregate the core takes. A platform fills this once per call (or caches
// it). Everything platform-specific is reachable only through here.
struct PlatformHost {
  Logger* logger = nullptr;              // required
  HttpClient* http = nullptr;            // required for load / async actions
  ConcurrencyGate* gate = nullptr;       // optional (nullptr => no cap)
  MemoryBudget* budget = nullptr;        // optional (nullptr => no gating)
  TextMeasurer* textMeasurer = nullptr;  // optional (nullptr => JS heuristic)
  VmConfig vm{};                         // by value
  TransportTimeouts transport{};         // by value; load/action paths use this
  // The jsi::Buffer for the bundle is passed per-call to the Dispatcher, not
  // stored here, because the same PlatformHost may serve a render(source) and a
  // load(.hbc).
};

}  // namespace rnwcore
