# Shared C++ Host-Core Interface for the RNWidget Hermes Host

This collapses the ~2045 lines across `android/.../HermesWidgetHost.cpp` (931) and `ios/.../RNWidgetHermesHost.mm` (1114) — which are ~85% byte-identical — into:

- **`rnwcore/`** — one pure-C++ static library, compiled by BOTH the Android NDK build and the iOS Xcode build. Zero `#import`, zero `<jni.h>`, zero `os_log`, zero `NSURLSession`, zero `__android_log`. Depends only on `<jsi/jsi.h>`, `<hermes/hermes.h>`, `<yoga/Yoga.h>`, and the STL.
- **`android/.../HermesWidgetHost.cpp`** — shrinks to a ~130-line JNI adapter: implements the shim with OkHttp up-calls + `__android_log`, bridges the 4 `JNIEXPORT` functions to the core dispatcher.
- **`ios/.../RNWidgetHermesHost.mm`** — shrinks to a ~130-line ObjC++ adapter: implements the shim with `NSURLSession` + `os_log`, bridges the 5 ObjC class methods to the same dispatcher.

The design is derived from concerns that *actually exist* today. It eliminates several concrete drifts at the C++ layer (Yoga OOB read, Yoga leak/UB on exception, body-cap location, heap-config fork, the envelope **field set**) and is explicit about the two drifts that the C++ layer can only *half*-fix because the authoritative value lives above it (the deadline default; the source-refusal behavior, which is net-new). Where a fix requires changing the Swift/Kotlin callers too, that is stated as a required follow-up rather than claimed as done.

---

## 0. The crux: `PlatformHost` — the only thing the core asks of a platform

Everything the core cannot do portably is funneled through ONE abstract struct. The core holds a `PlatformHost&` and makes **zero** direct platform calls.

```cpp
// rnwcore/include/rnwcore/PlatformHost.h
#pragma once
#include <cstdint>
#include <memory>
#include <string>
#include <vector>
#include <jsi/jsi.h>   // only for jsi::Buffer (the bundle source abstraction)

namespace rnwcore {

namespace jsi = facebook::jsi;

// ---------------------------------------------------------------------------
// Mailbox: the ONE cross-thread object the platform fetch transport touches.
// POD-only (mutex/cv/jobs). Held by shared_ptr so it OUTLIVES the runtime: a
// late/cancelled HTTP completion pushes into still-valid memory and is dropped
// via `alive`. Defined fully in the async-pump header; forward-declared here so
// the transport signature can reference it without pulling in pump internals.
// (Replaces today's per-platform g_table<token,weak_ptr<Mailbox>> on Android
//  AND the direct block-capture on iOS — see HttpClient below.)
struct Mailbox;

// ---------------------------------------------------------------------------
// Logger — replaces installConsole's hard-coded os_log/NSLog vs __android_log.
// The core's console host-fn + pump error paths call this; the sink is injected.
struct Logger {
  enum class Level { Log, Info, Warn, Error };
  virtual ~Logger() = default;
  virtual void log(Level level, const std::string& message) = 0;
  // iOS-only memory instrumentation (rnwPhysFootprintMB / os_proc_available_memory).
  // Default no-op so Android pays nothing and the core never #includes <mach/mach.h>.
  // INSTRUMENTATION ONLY: see MemoryBudget below for the (optional) gating seam.
  virtual void mark(const char* /*phase*/) {}
};

// ---------------------------------------------------------------------------
// FetchEnvelope — a CONCRETE shared struct + the ONE canonical JSON writer.
// This is the fix for the live envelope field-level drift: today Android's
// buildEnvelope emits {ok,status,statusText,headers,body} (RnwFetcher.kt:120-130)
// but iOS's buildFetchEnvelope emits {ok,status,headers,body} with NO statusText
// (.mm:546-551). The serializer must NOT be per-platform, or this drift persists.
//
// CONTRACT: the platform transport parses the raw HTTP response into the fields
// below and hands them to FetchEnvelope::toJson(); the platform NEVER writes the
// JSON itself. The body-cap, content-type gate, and header-lowercasing rules
// (the "build" rules) are the only things the platform still applies, because
// they touch native stream/response types — but the resulting FIELD SET and its
// serialization are fixed here. A conformance test (test/fetchEnvelope.*) pins
// the exact bytes for both the success and error shapes.
struct FetchEnvelope {
  bool ok = false;
  int  status = 0;
  std::string statusText;                                   // NOTE: iOS must now supply this
  std::vector<std::pair<std::string, std::string>> headers; // keys ALREADY lowercased by caller
  std::string body;
  std::string error;                                        // set iff !ok

  // The single canonical writer. ok  -> {"ok":true,"status":S,"statusText":"T",
  //                                       "headers":{...lowercased...},"body":"..."}
  //                              !ok -> {"ok":false,"error":"..."}
  std::string toJson() const;

  // Convenience for the error path so transports don't hand-roll the {ok:false}
  // literal (another place the two platforms could diverge).
  static std::string errorJson(const std::string& message);
};

// ---------------------------------------------------------------------------
// HttpClient — the fetch transport seam. Unifies NSURLSession (iOS) and the
// OkHttp/RnwFetcher JNI up-call (Android). The core's __RNW_FETCH host-fn calls
// start(); the platform runs the request OFF the owner thread and, on
// completion (any HTTP thread), parses the response into a FetchEnvelope, calls
// FetchEnvelope::toJson() (the SHARED writer), and pushes a Job into `mailbox`
// (POD-only, never JSI), then notifies its cv.
//
// THREAD CONTRACT (load-bearing, must not be weakened):
//   start() and cancelAll() are ALWAYS invoked on the OWNER thread — the same
//   thread that constructed the Dispatcher / the Mailbox — synchronously from
//   __RNW_FETCH and from RAII teardown respectively. They are NEVER called from
//   an HTTP/completion thread. Because of this, an adapter MAY cache a
//   thread-local handle (e.g. the Android adapter caches the owner JNIEnv* —
//   a JNIEnv* is thread-local and is UB to touch off its thread). A future
//   refactor that calls start()/cancelAll() off the owner thread WOULD BREAK
//   this and must re-derive the JNIEnv (AttachCurrentThread) instead.
//
// CRUCIAL: the core hands the platform a shared_ptr<Mailbox>, NOT a token. This
// is what lets iOS keep its clean direct-capture model AND lets Android stop
// needing the process-global g_table in the core. Android still needs an integer
// token to route its static nativeFetchComplete, but that token now lives inside
// the Android HttpClient impl, not in the core.
//
// TIMEOUT CONTRACT (the fix for the per-platform transport-timeout divergence;
// see TransportTimeouts below). The adapter MUST honor host.transport timeouts
// and MUST keep resourceTimeoutMs strictly below the pump deadline, so a slow
// server never outlives the refresh window. This relationship
// (deadline > resourceTimeout) is now a STATED INVARIANT, not an accident of two
// hardcoded numbers (iOS 6/7/no-wait vs Android call 6 / connect 5 / read 6).
struct HttpClient {
  virtual ~HttpClient() = default;

  // Owner thread. Fire-and-forget: enqueue the request; deliver the result by
  // pushing Job{reqId, FetchEnvelope::toJson()} into mailbox + cv.notify_all()
  // from whatever thread completes. optsJson = {"method","headers","body?"}
  // (see src/runtime/fetch.ts).
  virtual void start(uint64_t reqId,
                     const std::string& url,
                     const std::string& optsJson,
                     std::shared_ptr<Mailbox> mailbox) = 0;

  // Owner thread (RAII teardown). Cancel all in-flight requests for this boot.
  // Late completions after this are harmless no-ops (mailbox->alive is false).
  // iOS: [session invalidateAndCancel]. Android: RnwFetcher.cancelAll(token).
  virtual void cancelAll() = 0;
};

// ---------------------------------------------------------------------------
// TransportTimeouts — the timeout knob the HttpClient must honor. Lifts the
// hardcoded-and-divergent numbers (iOS timeoutIntervalForRequest=6 /
// ForResource=7 / waitsForConnectivity=NO at .mm:919-921; Android OkHttp
// callTimeout(6)/connectTimeout(5)/readTimeout(6) at RnwFetcher.kt:48-51) into a
// value the Dispatcher derives from the pump deadline and passes down.
struct TransportTimeouts {
  int connectTimeoutMs  = 5000;
  int requestTimeoutMs  = 6000;   // per-request idle/inactivity bound
  int resourceTimeoutMs = 7000;   // whole-call bound; MUST be < pump deadline
  bool waitsForConnectivity = false;
  // Helper: clamp resource/request below a given pump deadline, preserving the
  // deadline > resourceTimeout invariant even when a caller passes a short one.
  static TransportTimeouts boundedBy(int deadlineMs);
};

// ---------------------------------------------------------------------------
// VmConfig — the heap/VM-selection knob. Replaces the bootRuntime fork (iOS
// sets withInitHeapSize(2MB)+withMaxHeapSize; Android sets defaults only). Now
// a plain struct each platform fills; the core's bootRuntime applies it.
struct VmConfig {
  // 0 => use Hermes default (Android passes 0,0 today; iOS passes 2MB init).
  uint32_t initHeapBytes = 0;          // iOS: 2 << 20
  uint32_t maxHeapBytes  = 0;          // iOS: 24/64 << 20 (catchable OOM)
  // NET-NEW BEHAVIOR (not present today — see §1). When true, bootRuntime
  // inspects the buffer's first bytes for the Hermes bytecode magic and throws
  // BootError BEFORE evaluateJavaScript if the buffer is JS source. Today the
  // lean iOS VM simply lets evaluateJavaScript throw deep in eval (.mm:700,
  // comment .mm:699). This flag turns that deep throw into an explicit, early,
  // portable refusal. It is new code, not a relocation of existing code.
  bool bytecodeOnly = false;
};

// ---------------------------------------------------------------------------
// MemoryBudget — OPTIONAL gating seam for os_proc_available_memory().
// Today os_proc_available_memory() returning 0 is the SIGNAL that the ~30MB iOS
// extension is over its jetsam limit, but it is ONLY LOGGED (rnwLogMem,
// .mm:439-457) — no host reads it to abort a boot. This design does NOT
// silently imply gating exists. By default `gate == nullptr` everywhere and the
// budget influences NO control flow (instrumentation-only, matching today).
// A platform MAY supply an impl; if present, Dispatcher consults
// availableBytes() once before boot and returns an error card (without booting a
// runtime) when it reports a hard-zero / below-floor budget. Wiring this is a
// follow-up, not part of the extraction.
struct MemoryBudget {
  virtual ~MemoryBudget() = default;
  // 0 => over-limit / unavailable (iOS simulator also reports 0). Non-zero =>
  // approx bytes the process may still allocate.
  virtual uint64_t availableBytes() = 0;
};

// ---------------------------------------------------------------------------
// ConcurrencyGate — the live-runtime cap. iOS needs a process-wide
// dispatch_semaphore(1) (the ~30MB extension can't hold two runtimes); Android
// needs none. See §6 for the SCOPE decision (gate wraps ALL boots, not just
// load) — this is a pre-existing iOS latent gap the unification fixes.
struct ConcurrencyGate {
  virtual ~ConcurrencyGate() = default;
  virtual void acquire() = 0;   // blocks; iOS = dispatch_semaphore_wait
  virtual void release() = 0;   // iOS = dispatch_semaphore_signal
};

// ---------------------------------------------------------------------------
// The aggregate the core takes. A platform fills this once per call (or caches
// it). Everything platform-specific is reachable ONLY through here.
struct PlatformHost {
  Logger*          logger = nullptr;        // required
  HttpClient*      http   = nullptr;        // required only for load path
  ConcurrencyGate* gate   = nullptr;        // optional (nullptr => no cap)
  MemoryBudget*    budget = nullptr;        // optional (nullptr => no gating)
  VmConfig         vm{};                    // by value
  TransportTimeouts transport{};            // by value; load path passes to http
  // The jsi::Buffer for the bundle is passed per-call to the Dispatcher (see
  // §2 / §6), not stored here, because the same PlatformHost may serve a
  // render(source) and a load(.hbc).
};

}  // namespace rnwcore
```

**Why a `shared_ptr<Mailbox>` and not a token in the interface:** the analysis flagged the lifetime divergence — iOS captures the `Mailbox` directly in the URLSession block (no global table), Android uses a process-global `g_table<token, weak_ptr<Mailbox>>` because its `nativeFetchComplete` is a static JNI method with no captured state. By making the core hand the platform a `shared_ptr<Mailbox>`, **iOS's clean model becomes the core contract** and Android's token table becomes a private implementation detail *inside the Android `HttpClient`*. One model, both platforms satisfied.

**Why `FetchEnvelope` is a concrete struct + one writer (not just a prose spec):** the previous "one-spec" idea enumerated only the *build rules* (body-cap, content-type gate, header-lowercasing) and explicitly did **not** pin the **field set** — which is exactly where the live drift is (Android emits `statusText`, iOS does not). A prose spec that omits the field set would let that drift persist. The struct + `toJson()` make the field set a single compile-time fact; the iOS adapter is now *forced* to supply `statusText` because the struct has the field and the conformance test pins the bytes.

---

## 1. VM lifecycle / runtime cradle

```cpp
// rnwcore/include/rnwcore/Runtime.h
#pragma once
#include <memory>
#include <jsi/jsi.h>
#include "rnwcore/PlatformHost.h"

namespace rnwcore {
namespace jsi = facebook::jsi;

struct LoadState;  // fwd; defined in AsyncPump.h

// Thrown by boot() when vm.bytecodeOnly is set and the buffer is NOT Hermes
// bytecode. The dispatcher catches it and emits an error card.
struct BootError : std::runtime_error { using std::runtime_error::runtime_error; };

// Returns true iff `buffer` begins with the Hermes bytecode magic. Portable —
// pure byte inspection, no platform help — so it lives in the core. (Hermes
// bytecode starts with the 8-byte magic 0x1F1903C103BC1FC6, little-endian, as
// emitted by hermesc / the .hbc writer.) This is the concrete detection the
// bytecodeOnly refusal needs; it is NEW code.
bool looksLikeHbc(const jsi::Buffer& buffer);

// Owns exactly one jsi::Runtime. INVARIANT: constructed, used, and destroyed on
// ONE owner thread; every jsi call goes through *this. Non-copyable, non-movable
// across threads. The destructor enforces teardown ORDERING (see ~Cradle).
class RuntimeCradle {
 public:
  // Boot a fresh one-shot Hermes runtime:
  //   makeHermesRuntime(RuntimeConfig.withMicrotaskQueue(true) [+ GCConfig]) ->
  //   install console/scheduling/yoga (+ fetch if loadState) -> evaluate buffer
  //   -> drainMicrotasks once (settles registerWidget/defineAction side effects)
  //
  // If vm.bytecodeOnly && !looksLikeHbc(*buffer): throw BootError("expected
  // bytecode") BEFORE installing host fns / calling evaluateJavaScript. This is
  // the explicit, early, portable replacement for today's deep eval throw on
  // the lean VM (.mm:700). It is NEW behavior, called out as such.
  static std::unique_ptr<RuntimeCradle> boot(
      std::shared_ptr<const jsi::Buffer> buffer,
      const char* sourceURL,
      const VmConfig& vm,
      Logger& logger,
      HttpClient* http,           // nullptr => no __RNW_FETCH installed
      const TransportTimeouts& transport,  // forwarded to http on start()
      LoadState* loadState);      // nullptr unless this is the load path

  jsi::Runtime& rt() { return *runtime_; }

  // RAII teardown with LOAD-BEARING ORDER (was duplicated as struct Teardown in
  // BOTH hosts). Caller wires loadState_/http_ before destruction so the dtor
  // can run the ordered shutdown:
  //   1. loadState->tearingDown = true
  //   2. mailbox: alive=false, shuttingDown=true (under lock)
  //   3. http->cancelAll()            (async; late completions become no-ops)
  //   4. resolve remaining pendings with {"ok":false,"error":"timeout"} + drain
  //   5. loadState->pendings.clear()  (release jsi::Functions WHILE VM ALIVE)
  //   6. runtime_.reset()            (destroy the VM AFTER pendings empty)
  // Step 5-before-6 is the invariant that prevents UAF: a jsi::Function holds a
  // pointer into the runtime; destroying the runtime first is UB.
  ~RuntimeCradle();

  RuntimeCradle(const RuntimeCradle&) = delete;
  RuntimeCradle& operator=(const RuntimeCradle&) = delete;

 private:
  RuntimeCradle(std::unique_ptr<jsi::Runtime> rt, LoadState* ls, HttpClient* h)
      : runtime_(std::move(rt)), loadState_(ls), http_(h) {}

  std::unique_ptr<jsi::Runtime> runtime_;
  LoadState* loadState_ = nullptr;   // non-owning; owned by the dispatcher frame
  HttpClient* http_ = nullptr;       // non-owning
};

}  // namespace rnwcore
```

```cpp
// rnwcore/src/Runtime.cpp  (bodies — pseudocode where noisy)
bool looksLikeHbc(const jsi::Buffer& b) {
  static constexpr uint8_t kMagic[8] =
      {0xC6, 0x1F, 0xBC, 0x03, 0xC1, 0x03, 0x19, 0x1F};  // LE of 0x1F1903C103BC1FC6
  return b.size() >= sizeof(kMagic) &&
         std::memcmp(b.data(), kMagic, sizeof(kMagic)) == 0;
}

std::unique_ptr<RuntimeCradle> RuntimeCradle::boot(
    std::shared_ptr<const jsi::Buffer> buffer, const char* sourceURL,
    const VmConfig& vm, Logger& logger, HttpClient* http,
    const TransportTimeouts& transport, LoadState* ls) {
  logger.mark("before-boot");

  // NET-NEW: refuse source on a lean VM at the boundary, not deep in eval.
  if (vm.bytecodeOnly && !looksLikeHbc(*buffer))
    throw BootError("lean VM requires bytecode (.hbc); got JS source");

  auto gc = hermes::vm::GCConfig::Builder();
  if (vm.initHeapBytes) gc.withInitHeapSize(vm.initHeapBytes);
  if (vm.maxHeapBytes)  gc.withMaxHeapSize(vm.maxHeapBytes);
  auto config = hermes::vm::RuntimeConfig::Builder()
                    .withMicrotaskQueue(true)
                    .withGCConfig(gc.build())
                    .build();
  auto runtime = facebook::hermes::makeHermesRuntime(config);
  jsi::Runtime& r = *runtime;

  HostGlobals::installConsole(r, logger);
  HostGlobals::installScheduling(r);
  HostGlobals::installYogaLayout(r);                       // hardened version (see §3)
  if (http && ls) HostGlobals::installFetch(r, *ls, *http, transport);  // BEFORE eval

  r.evaluateJavaScript(std::move(buffer), sourceURL);
  r.drainMicrotasks();
  logger.mark("after-eval");
  return std::unique_ptr<RuntimeCradle>(new RuntimeCradle(std::move(runtime), ls, http));
}
```

**Drift fixed:** the `bootRuntime` signature fork (`std::string` + microtask-only on Android vs `Buffer` + GCConfig on iOS) collapses into one `boot(buffer, vm, ...)`. Heap sizing is now a `VmConfig` value, not a `#ifdef`.

**New behavior, flagged as such:** `bytecodeOnly` source-refusal does not exist today — today iOS lets `evaluateJavaScript` throw deep in eval (`.mm:700`). The core now detects source-vs-bytecode by inspecting the Hermes magic header (`looksLikeHbc`) inside `boot()` and throws `BootError` *before* `evaluateJavaScript`. The detection is portable byte inspection, so it lives in the core, but it is net-new code, not a relocation.

---

## 2. Bundle buffer loader — `.hbc` mmap vs JS source, lean vs full

The previous draft wrapped buffers in a `BundleSource` virtual interface whose `buffer()` could return `nullptr` — one indirection (and one error branch per dispatch method) more than needed, since both real call sites construct the buffer eagerly and immediately. We drop the interface. The Dispatcher takes a `shared_ptr<const jsi::Buffer>` directly (already nullable, so the "could not open" case is a single null check at the top of each dispatch method, not a virtual call). The only non-trivial buffer — the mmap one — stays in the core as a **free factory**, because it is portable POSIX and is reused by iOS today and by Android once it extracts an asset to a file.

```cpp
// rnwcore/include/rnwcore/BundleBuffer.h
#pragma once
#include <memory>
#include <string>
#include <jsi/jsi.h>

namespace rnwcore {
namespace jsi = facebook::jsi;

// Bytes already in memory (Android byte[] -> std::string; iOS NSString source).
// Trivial enough to construct at the call site; provided as a one-liner helper
// only so callers don't repeat the make_shared.
inline std::shared_ptr<const jsi::Buffer> bufferFromBytes(std::string bytes) {
  return std::make_shared<jsi::StringBuffer>(std::move(bytes));
}

// mmap a file read-only (clean, demand-paged, reclaimable pages — the low-
// footprint .hbc path). PORTABLE POSIX (open/fstat/mmap/munmap), so it is in
// the CORE, not the iOS shim. Returns nullptr if open/mmap fails (caller emits
// an error card). The returned buffer owns the mapping and munmaps on destroy.
std::shared_ptr<const jsi::Buffer> mmapFile(const std::string& path);

}  // namespace rnwcore
```

Hermes auto-detects source vs bytecode from the buffer's magic header, so the SAME boot path serves both; the `Dispatcher` only ever sees a `shared_ptr<const jsi::Buffer>`.

- **lean vs full VM**: expressed purely through `VmConfig::bytecodeOnly`. The core never links a specific VM — that is a *build-time* choice (which `hermes.xcframework` / prefab the adapter links). `bytecodeOnly` only changes the core's *behavior* (refuse source early via `looksLikeHbc`, per §1).
- **The mmap buffer** (`mmapFile`, internally a `class MmapBuffer : public jsi::Buffer`) moves out of the `.mm` into the core because it's portable POSIX. The iOS adapter just calls `mmapFile(path)`.

---

## 3. Host-function installers (the JS contract surface)

```cpp
// rnwcore/include/rnwcore/HostGlobals.h
#pragma once
#include <jsi/jsi.h>
#include "rnwcore/PlatformHost.h"

namespace rnwcore {
namespace jsi = facebook::jsi;
struct LoadState;

// All installers are pure JSI (the portable mechanism — wins over Android's
// source-eval bootstrap, per the analysis: the JSI path works on the lean VM
// which can't compile source). This ERASES the console/scheduling install-
// mechanism drift between the two hosts.
struct HostGlobals {
  // __RNW_log(level,message) -> logger.log(...); then a console{log,warn,error,
  // info} object built via JSI host fns (NOT source eval). Logger is injected,
  // so os_log vs __android_log is no longer hard-coded in the installer.
  static void installConsole(jsi::Runtime&, Logger&);

  // queueMicrotask (Promise.resolve().then), setTimeout/clearTimeout (microtask,
  // delay ignored), setInterval/clearInterval (no-ops). Pure JSI.
  static void installScheduling(jsi::Runtime&);

  // __RNW_YOGA_LAYOUT(ir) -> Frame[]. The HARDENED version is the only version:
  //   * NodeBag RAII frees EVERY node exactly once on EVERY exit path (success,
  //     early-return, or a jsi exception thrown mid-IR-read) using non-recursive
  //     YGNodeFree — fixes Android's YGNodeFreeRecursive(root) leak/double-free.
  //   * bounds guard: `if (n==0 || root<0 || root>=n) return Array(rt,0);` BEFORE
  //     indexing y[root] — fixes Android's OOB read on garbage IR.
  static void installYogaLayout(jsi::Runtime&);

  // __RNW_FETCH(url, optsJson) -> Promise<string>. Budget/concurrency/teardown
  // gating (kFetchBudget=16, kMaxConcurrent=2), Promise-executor capture into
  // LoadState.pendings, then http.start(reqId, url, opts, loadState.mailbox).
  // `transport` is captured so the adapter honors the bounded timeouts.
  static void installFetch(jsi::Runtime&, LoadState&, HttpClient&,
                           const TransportTimeouts&);
};

}  // namespace rnwcore
```

The Yoga installer body is the iOS version verbatim — the single most important drift fix:

```cpp
// rnwcore/src/HostGlobals_Yoga.cpp  (the body that becomes canonical)
// ... build nodes into a NodeBag (RAII frees all on any path) ...
const int root = (int)input.getProperty(rt, "root").asNumber();
if (n == 0 || root < 0 || (size_t)root >= n)   // <-- the guard Android LACKS
  return jsi::Array(rt, 0);                      //     today (OOB read fixed)
YGNodeCalculateLayout(y[root], availW, availH, YGDirectionLTR);
// ... read frames ...
return result;   // ~NodeBag YGNodeFree(each) exactly once  <-- leak fix
```

**Drifts fixed:** Yoga OOB read and Yoga leak/exception-UB both vanish because there is now *one* `installYogaLayout` and it is the hardened one. The Node test (`test/yogaExecutorNode.mjs`) still pins the IR→enum mapping; now there's only one native consumer of that contract instead of two-that-must-be-hand-synced.

---

## 4. Async load pump + Mailbox

```cpp
// rnwcore/include/rnwcore/AsyncPump.h
#pragma once
#include <condition_variable>
#include <cstdint>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>
#include <jsi/jsi.h>

namespace rnwcore {
namespace jsi = facebook::jsi;

struct Job { uint64_t id; std::string payload; };  // FetchEnvelope::toJson() output

// Cross-thread, POD-only. shared_ptr-held so it OUTLIVES the runtime; a
// HttpClient completion on an arbitrary thread pushes here and notifies cv.
struct Mailbox {
  std::mutex mtx;
  std::condition_variable cv;
  std::vector<Job> jobs;
  bool alive = true;          // false once teardown begins; late jobs dropped
  bool shuttingDown = false;
  // Helper the platform HttpClient calls (so the push/notify rule lives once):
  void deliver(uint64_t id, std::string payload) {
    { std::lock_guard<std::mutex> lk(mtx);
      if (!alive) return;
      jobs.push_back(Job{id, std::move(payload)}); }
    cv.notify_all();
  }
};

struct Pending { jsi::Function resolve; jsi::Function reject; };

// OWNER-THREAD-ONLY. jsi::Functions live ONLY in `pendings` — never captured by
// any platform callback (those capture only the Mailbox shared_ptr + integer id).
struct LoadState {
  std::unordered_map<uint64_t, Pending> pendings;
  uint64_t nextLocalId = 1;
  std::shared_ptr<Mailbox> mbx;
  bool settled = false;
  bool tearingDown = false;
  std::optional<std::string> loadResult;
  int fetchCount = 0;
  int inFlight = 0;
  // NOTE: the Android-only `JNIEnv* env` field (today .cpp:79, used for
  // RnwFetcher up-calls at .cpp:404-423) is GONE from the core. JNI is now a
  // platform detail living inside the Android HttpClient, whose owner-thread
  // JNIEnv* is safe to cache PRECISELY because HttpClient::start/cancelAll are
  // contractually owner-thread-only (see HttpClient thread contract in §0).
};

constexpr int kMicrotaskBudget = 2048;
constexpr int kFetchBudget    = 16;
constexpr int kMaxConcurrent  = 2;

// Owner-thread-only. Drain completed HTTP jobs; resolve matching Pending;
// dec inFlight. Always RESOLVE (even {ok:false}) — JS fetch polyfill maps
// env.ok===false to a thrown Error.
void settlePass(jsi::Runtime&, LoadState&);

// Bounded-wait pump to deadline. Invariants baked in (verbatim from both hosts):
//   (A) drainMicrotasks(kMicrotaskBudget) in a bounded loop (re-arming
//       microtask can't trap us past the deadline)
//   (B) settlePass (reactions run on next (A))
//   (C) break on settled or deadline
//   (D) read jobs under the SAME mutex the completion writes (no lost wakeup);
//       non-empty queue ALWAYS drained before honoring the deadline
//   (E) cv.wait_for in predicate form, sliced to 50ms (GC safepoint cadence),
//       woken by jobs/!alive/shuttingDown
//   + noProgress fixed-point bail (>=64) for a bare unresolved promise.
void pumpLoad(jsi::Runtime&, LoadState&, int deadlineMs);

// JSON.parse the {ok,data} envelope via the runtime's own JSON, re-stringify
// data. "" when ok:false / data null.
std::string extractLoadData(jsi::Runtime&, const std::string& envelopeJson);

}  // namespace rnwcore
```

**Threading invariants (unchanged, now stated once):**
1. **One owner thread** owns the `jsi::Runtime` and makes *every* JSI call (boot, all host-fn bodies run synchronously on it, settle, render). `HttpClient::start`/`cancelAll` are also owner-thread-only — this is what makes the Android adapter's cached owner `JNIEnv*` safe (§0).
2. **HTTP completions land off-thread** and do **POD-only** work: `mailbox->deliver(id, FetchEnvelope::toJson())`. They never touch `jsi`, `LoadState`, or `Pending`.
3. **`Mailbox` outlives the runtime** (shared_ptr), so a completion racing teardown writes valid memory and is dropped via `alive`.
4. **Marshal-back** happens only in `settlePass` on the owner thread.

---

## 5. Error handling / error-card production

```cpp
// rnwcore/include/rnwcore/Errors.h
#pragma once
#include <string>
namespace rnwcore {
std::string jsonEscape(const std::string&);
// One-Text error card as SerializedNode[] (red View>Text) — the EXACT literal
// both renderers (RemoteViews / SwiftUI) already consume. ONE copy now.
std::string errorCardJson(const std::string& message);
// The action-path failure envelope, also one copy.
inline std::string actionErrorJson(const std::string& msg) {
  return "{\"ok\":false,\"error\":\"" + jsonEscape(msg) + "\"}";
}
}  // namespace rnwcore
```

---

## 6. ABI dispatcher — the C++ side of the 4 `__RNW_*` entries

This unifies Android's *inlined* `nativeRender`/`nativeInvokeAction` with iOS's already-factored `renderCore`/`invokeCore`/`loadAndRenderCore`, plus adds the missing `policy` caller (today only JS-side `__RNW_WIDGET_POLICY` exists; no native caller in either host).

```cpp
// rnwcore/include/rnwcore/Dispatcher.h
#pragma once
#include <memory>
#include <string>
#include <jsi/jsi.h>
#include "rnwcore/PlatformHost.h"

namespace rnwcore {
namespace jsi = facebook::jsi;

// Opts the render/load entries forward (cell size + widget name). ONE builder —
// replaces the 3+ hand-concatenated `{"width":..` literals across both hosts.
struct RenderOpts {
  double width = 0, height = 0;
  std::string widgetName;     // optional
  std::string toJson() const; // {"width":W,"height":H[,"widget":"name"]}
};

// Inputs are all JSON strings (string-in/string-out ABI). storageJson is the
// persisted WidgetStorage blob in; for actions, the {ok,...,state} envelope
// carries any written state back OUT (the adapter persists it). The core is
// storage-SCHEMA-agnostic — it just threads the blob through.
//
// The bundle is passed as a shared_ptr<const jsi::Buffer> (nullable). Each
// method null-checks it once and emits errorCardJson("could not open bundle")
// if null — no virtual-buffer indirection.
class Dispatcher {
 public:
  Dispatcher(std::shared_ptr<const jsi::Buffer> bundle, PlatformHost& host)
      : bundle_(std::move(bundle)), host_(host) {}

  // __RNW_WIDGET_RENDER(props, opts, storage) — sync pure render.
  std::string render(const std::string& propsJson, const RenderOpts&,
                     const std::string& storageJson);

  // __RNW_ACTIONS.invoke(name, params, storage) -> {ok,result|error,state?}.
  std::string invokeAction(const std::string& name,
                           const std::string& paramsJson,
                           const std::string& storageJson);

  // __RNW_LOAD(name, ctx) [async pump to deadline] then __RNW_WIDGET_RENDER with
  // the loaded data as the 4th arg. ONE boot for load+render.
  // MUST be called on a background owner thread (the pump blocks to deadlineMs).
  std::string loadAndRender(const std::string& propsJson, const RenderOpts&,
                            const std::string& storageJson,
                            const std::string& ctxJson, int deadlineMs);

  // __RNW_WIDGET_POLICY(name) -> RefreshPolicy JSON. (New native caller; today
  // JS defines it but neither host calls it.) boot -> call -> string.
  std::string policy(const std::string& widgetName);

 private:
  // Every public method acquires the gate (see SCOPE note below) and boots a
  // runtime. The gate wraps ALL boots, not just load (corrects a pre-existing
  // iOS gap).
  struct GateGuard {
    ConcurrencyGate* g;
    explicit GateGuard(ConcurrencyGate* g) : g(g) { if (g) g->acquire(); }
    ~GateGuard() { if (g) g->release(); }
  };

  std::shared_ptr<const jsi::Buffer> bundle_;
  PlatformHost& host_;
};

// The SINGLE shared default used by BOTH adapters for the dl?dl:default
// FALLBACK. See the deadline note below: this governs only the C++ fallback,
// NOT the numbers the Swift/Kotlin callers pass.
constexpr int kDefaultDeadlineMs = 12000;

}  // namespace rnwcore
```

```cpp
// rnwcore/src/Dispatcher.cpp  (representative bodies)
std::string Dispatcher::render(const std::string& props, const RenderOpts& o,
                               const std::string& storage) {
  GateGuard gate{host_.gate};                 // ALL boots are gated, not just load
  if (!bundle_) return errorCardJson("could not open bundle");
  if (host_.budget && host_.budget->availableBytes() == 0)  // optional gating; no-op by default
    return errorCardJson("insufficient memory");
  try {
    auto cradle = RuntimeCradle::boot(bundle_, "widget.bundle.js", host_.vm,
                                      *host_.logger, /*http=*/nullptr,
                                      host_.transport, /*loadState=*/nullptr);
    jsi::Runtime& rt = cradle->rt();
    // getProperty(__RNW_WIDGET_RENDER) -> guard -> call(props, opts, storage)
    // (bind args to const Value* to dodge the variadic-call overload foot-gun —
    //  the comment that was copy-pasted 6 times now exists once)
    // -> drainMicrotasks -> logger.mark("after-render") -> return string/card.
  } catch (const BootError& e) { return errorCardJson(e.what()); }
    catch (const jsi::JSError& e) { return errorCardJson("JS error: " + e.getMessage()); }
    catch (const std::exception& e) { return errorCardJson(std::string("Native error: ") + e.what()); }
    catch (...) { return errorCardJson("Unknown native error"); }
}

std::string Dispatcher::loadAndRender(/*...*/, int deadlineMs) {
  GateGuard gate{host_.gate};
  if (!bundle_) return errorCardJson("could not open bundle");
  if (host_.budget && host_.budget->availableBytes() == 0)
    return errorCardJson("insufficient memory");
  // host_.transport = TransportTimeouts::boundedBy(deadlineMs);  // keep resource < deadline
  // LoadState st; st.mbx = make_shared<Mailbox>();
  // cradle = boot(bundle_, ..., host_.http, host_.transport, &st);   // installs __RNW_FETCH
  // wire RuntimeCradle's teardown to st + host_.http (ordered shutdown)
  // call __RNW_LOAD -> then(onSettle,onErr) -> pumpLoad(rt, st, deadlineMs)
  // dataJson = extractLoadData(...); then __RNW_WIDGET_RENDER(props,opts,storage,data)
}
```

**ConcurrencyGate scope — corrects a pre-existing iOS gap.** Today the iOS semaphore is taken ONLY in `loadAndRenderCore` (`.mm:913`), but `render` and `invokeAction` *also* boot a full Hermes runtime in the same ~30MB extension and are NOT gated. A render concurrent with a load (or two renders) can already exceed the one-live-runtime cap. Since the cap is genuinely process-wide (the extension can hold exactly one runtime), the `GateGuard` now wraps **render, invokeAction, loadAndRender, and policy** — every method that boots a runtime — not just load. This is flagged as a latent iOS bug the unification fixes, not merely inherited.

**Deadline default — only HALF the fix lives here, and the design says so.** `kDefaultDeadlineMs = 12000` governs *only* the `dl ? dl : kDefaultDeadlineMs` fallback inside the C++ adapter (and there is no C++ default in the iOS `.mm` today — `loadAndRenderWithBundlePath` takes `deadlineMs` as a required arg). The numbers that *actually* reach the pump are decided ABOVE this layer:

- iOS Swift `RNWidgetRuntime.loadAndRender(deadlineMs: Int32 = 8000)` (`RNWidgetRuntime.swift:73`)
- Android Kotlin `DEFAULT_DEADLINE_MS = 20_000` (`HermesWidgetHost.kt:122`)

A C++ constant does **not** change either of those. The drift is therefore only fully resolved if the Swift `loadAndRender` default and the Kotlin `DEFAULT_DEADLINE_MS` are *also* aligned to the shared value (or, better, the constant is exposed through the ABI so both callers read one number). That alignment is a **required follow-up in the Swift/Kotlin callers**, not something the C++ layer can claim on its own.

---

## 7. iOS adapter shrinks to a thin shim (~130 lines)

```objc
// ios/Sources/RNWidgetHost/RNWidgetHermesHost.mm  (AFTER)
#import "RNWidgetHermesHost.h"
#import <os/log.h>
#include "rnwcore/Dispatcher.h"
#include "rnwcore/BundleBuffer.h"
using namespace rnwcore;

// --- shim impls -------------------------------------------------------------
namespace {

struct OsLogLogger : Logger {
  void log(Level lvl, const std::string& m) override {
    os_log_with_type(RNWLog(), mapType(lvl), "%{public}s", m.c_str());
    NSLog(@"[RNWidget] %s", m.c_str());
  }
  void mark(const char* phase) override { rnwLogMem(phase); }  // task_info/os_proc (instrumentation only)
};

// NSURLSession transport. start()/cancelAll() are owner-thread-only (per the
// HttpClient contract), so no JSI/LoadState is ever captured — only the Mailbox
// shared_ptr + reqId in the completion block. iOS now ALSO emits statusText into
// the FetchEnvelope (the field it omits today), built via the SHARED toJson().
struct UrlSessionHttp : HttpClient {
  NSURLSession* session;  // per-boot ephemeral
  TransportTimeouts t;    // applied to the session config below
  void configure(const TransportTimeouts& tt) {
    t = tt;
    NSURLSessionConfiguration* cfg = NSURLSessionConfiguration.ephemeralSessionConfiguration;
    cfg.timeoutIntervalForRequest  = t.requestTimeoutMs  / 1000.0;   // was hardcoded 6
    cfg.timeoutIntervalForResource = t.resourceTimeoutMs / 1000.0;   // was hardcoded 7
    cfg.waitsForConnectivity       = t.waitsForConnectivity;          // was hardcoded NO
    session = [NSURLSession sessionWithConfiguration:cfg];
  }
  void start(uint64_t reqId, const std::string& url, const std::string& opts,
             std::shared_ptr<Mailbox> mbx) override {
    // build NSMutableURLRequest from url+opts; dataTaskWithRequest completion:
    //   FetchEnvelope e; e.ok=...; e.status=...; e.statusText=resp.statusText;
    //   e.headers = lowercased pairs; e.body = capped(d);   // 256KB cap applied here
    //   mbx->deliver(reqId, e.toJson());                    // SHARED writer
    //   [task resume];
  }
  void cancelAll() override { [session invalidateAndCancel]; }
};

struct SemaphoreGate : ConcurrencyGate {   // process-wide cap=1; now wraps ALL boots
  void acquire() override { dispatch_semaphore_wait(rnwRuntimeSemaphore(), DISPATCH_TIME_FOREVER); }
  void release() override { dispatch_semaphore_signal(rnwRuntimeSemaphore()); }
};

PlatformHost makeHost(OsLogLogger* log, UrlSessionHttp* http, SemaphoreGate* gate,
                      bool bytecodeOnly, int deadlineMs) {
  PlatformHost h; h.logger = log; h.http = http; h.gate = gate;
  h.vm = VmConfig{ 2u<<20, 24u<<20, bytecodeOnly };           // iOS heap policy lives HERE
  h.transport = TransportTimeouts::boundedBy(deadlineMs);     // resource < deadline, enforced
  if (http) http->configure(h.transport);
  return h;
}
}  // namespace

// --- ObjC ABI bridges (each ~3 lines) ---------------------------------------
@implementation RNWidgetHermesHost
+ (NSString*)renderWithBundlePath:(NSString*)p props:(NSString*)pr
   widgetName:(NSString*)w width:(double)wd height:(double)ht storage:(NSString*)s {
  OsLogLogger log; SemaphoreGate gate;
  PlatformHost host = makeHost(&log, nullptr, &gate, /*lean=*/true, 0);  // gated now too
  Dispatcher d(mmapFile(toStd(p)), host);
  return toNS(d.render(toStd(pr), RenderOpts{wd, ht, toStd(w)}, toStd(s)));
}
+ (NSString*)loadAndRenderWithBundlePath:(NSString*)p /*...*/ deadlineMs:(int)dl {
  int deadline = dl ? dl : kDefaultDeadlineMs;   // C++ FALLBACK only; Swift default still 8000 (see §6)
  OsLogLogger log; UrlSessionHttp http; SemaphoreGate gate;
  PlatformHost host = makeHost(&log, &http, &gate, /*lean=*/true, deadline);
  Dispatcher d(mmapFile(toStd(p)), host);
  return toNS(d.loadAndRender(/*...*/, deadline));
}
// renderWithBundle: (bufferFromBytes), invokeAction*: mirror the above (gated).
@end
```

Everything between `namespace {` and `@implementation` in the old 1114-line file — the Yoga engine, pump, structs, JSON helpers, cores, the envelope writer — **is gone**, now in `rnwcore`. The `.mm` keeps only `os_log`/`NSLog`, `NSURLSession` (with timeouts now sourced from `TransportTimeouts`), `task_info`/`os_proc_available_memory` probes (instrumentation only), the semaphore, `toStd`/`toNS`, and the 5 ObjC bridges. It must now populate `FetchEnvelope::statusText` (the field it omits today) and call the shared `toJson()`.

---

## 8. Android adapter shrinks to a thin shim (~130 lines)

```cpp
// android/src/main/cpp/HermesWidgetHost.cpp  (AFTER)
#include <jni.h>
#include <android/log.h>
#include "rnwcore/Dispatcher.h"
#include "rnwcore/BundleBuffer.h"
using namespace rnwcore;

namespace {

struct LogcatLogger : Logger {
  void log(Level lvl, const std::string& m) override {
    __android_log_print(mapPrio(lvl), "RNWidgetHermes", "%s", m.c_str());
  }
  // mark() defaults to no-op — "Android has no 30MB wall".
};

// OkHttp transport via JNI up-call to RnwFetcher.kt. The process-global token
// table that USED to live in the core now lives HERE, private to Android.
// ownerEnv is safe to cache because start()/cancelAll() are owner-thread-only
// per the HttpClient contract (a JNIEnv* is thread-local; UB to touch off-thread).
struct OkHttpHttp : HttpClient {
  uint64_t token;                      // routes the static nativeFetchComplete
  std::shared_ptr<Mailbox> mbx;        // registered in g_table[token] (weak)
  JNIEnv* ownerEnv;                    // owner-thread env for up-calls (cached — see contract)
  void start(uint64_t reqId, const std::string& url, const std::string& opts,
             std::shared_ptr<Mailbox> m) override {
    mbx = m;  // ensure g_table[token] -> weak(m)
    // ensureFetcher(ownerEnv); CallStaticVoidMethod(start, token, reqId, jurl, jopts)
    // (no bridge -> m->deliver(reqId, FetchEnvelope::errorJson("fetch bridge unavailable")))
  }
  void cancelAll() override { /* CallStaticVoidMethod(cancelAll, token) on ownerEnv */ }
};

// process-global routing (Android-only, no longer in the core):
std::atomic<uint64_t> g_nextToken{1};
std::mutex g_tableMtx;
std::unordered_map<uint64_t, std::weak_ptr<Mailbox>> g_table;
}  // namespace

// --- JNI ABI bridges --------------------------------------------------------
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_appsent_widget_HermesWidgetHost_nativeRender(
    JNIEnv* env, jobject, jbyteArray bundleB, jbyteArray propsB,
    jbyteArray nameB, jint wDp, jint hDp, jbyteArray storageB) {
  LogcatLogger log;
  PlatformHost host; host.logger = &log; host.vm = VmConfig{}; // defaults; gate=nullptr
  Dispatcher d(bufferFromBytes(toStdString(env, bundleB)), host);
  std::string r = d.render(toStdString(env, propsB),
                           RenderOpts{(double)wDp,(double)hDp, toStdString(env,nameB)},
                           toStdString(env, storageB));
  return toByteArray(env, r);
}

extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_appsent_widget_HermesWidgetHost_nativeLoadAndRender(
    JNIEnv* env, jobject, /*...bytes...*/, jint deadlineMs) {
  int deadline = deadlineMs ? deadlineMs : kDefaultDeadlineMs;  // C++ FALLBACK only; Kotlin default still 20_000 (see §6)
  LogcatLogger log;
  OkHttpHttp http; http.token = g_nextToken.fetch_add(1); http.ownerEnv = env;
  PlatformHost host; host.logger = &log; host.http = &http; host.gate = nullptr;
  host.transport = TransportTimeouts::boundedBy(deadline);      // OkHttp adapter honors these
  Dispatcher d(bufferFromBytes(toStdString(env, bundleB)), host);
  std::string r = d.loadAndRender(/*...*/, deadline);
  { std::lock_guard<std::mutex> lk(g_tableMtx); g_table.erase(http.token); }
  return toByteArray(env, r);
}

// nativeInvokeAction: mirrors nativeRender via d.invokeAction(...).

// Static callback from an OkHttp thread — POD-only, routes to the right Mailbox.
extern "C" JNIEXPORT void JNICALL
Java_com_appsent_widget_RnwFetcher_nativeFetchComplete(
    JNIEnv* env, jclass, jlong token, jlong id, jbyteArray envB) {
  std::shared_ptr<Mailbox> mbx;
  { std::lock_guard<std::mutex> lk(g_tableMtx);
    auto it = g_table.find((uint64_t)token); if (it!=g_table.end()) mbx = it->second.lock(); }
  if (mbx) mbx->deliver((uint64_t)id, toStdString(env, envB));  // core's helper
}
```

Note the Android transport already honors `TransportTimeouts` by passing them through to the OkHttp builder (today `callTimeout(6)/connectTimeout(5)/readTimeout(6)` are hardcoded in `RnwFetcher.kt:48-51` — those become parameters supplied from `host.transport`, keeping `resourceTimeoutMs` bounded below the deadline). The Android `.cpp` keeps only `toStdString`/`toByteArray` (byte[] marshaling), `__android_log`, the OkHttp JNI up-call cache + token table, and the 4 JNI bridges. The Yoga engine, pump, structs, helpers, cores, the envelope writer — **gone into `rnwcore`**. Android's `buildEnvelope` (RnwFetcher.kt) is rewritten to populate the same `FetchEnvelope` field set and the shared `toJson()` is the only serializer.

---

## Threading / ownership invariants (the contract the core enforces)

| Invariant | Where enforced |
|---|---|
| One owner thread owns the `jsi::Runtime`; every JSI call goes through it | `RuntimeCradle` is non-copyable; all dispatcher methods run on the caller (owner) thread |
| `HttpClient::start`/`cancelAll` are **owner-thread-only** (so adapters may cache thread-local handles like `JNIEnv*`) | Stated in the `HttpClient` contract (§0); both adapters call them only from `__RNW_FETCH` / teardown on the owner thread |
| HTTP completions do **POD-only** work | `HttpClient::start` gets only `shared_ptr<Mailbox>` + `uint64_t`; `Mailbox::deliver` is the only entry; no JSI reachable |
| `Mailbox` outlives the runtime | `shared_ptr<Mailbox>` captured by the platform transport; runtime is `unique_ptr` destroyed first |
| jsi::Functions released **before** `runtime.reset()` | `~RuntimeCradle` step 5 (`pendings.clear()`) precedes step 6 (`runtime_.reset()`) |
| In-flight HTTP cancelled before teardown completes | `~RuntimeCradle` step 3 calls `http_->cancelAll()`; late completions dropped via `mailbox->alive` |
| No lost wakeup in the pump | `jobs` read under the same mutex the completion writes; predicate-form `cv.wait_for`; non-empty queue always drained before honoring deadline |
| Live-runtime cap is platform policy, applied to **all** boots | `ConcurrencyGate` injected; iOS supplies semaphore(1) wrapping render/invoke/load/policy; Android supplies `nullptr` |
| `resourceTimeout < pump deadline` | `TransportTimeouts::boundedBy(deadlineMs)` in the Dispatcher; both transports honor the result |

## Drift fixes delivered by this design

**Fully fixed at the C++ layer (one definition, both platforms):**

1. **Yoga OOB read** — Android lacked the `n==0 || root<0 || root>=n` guard. One `installYogaLayout` (the hardened iOS body) eliminates it.
2. **Yoga leak / exception-UB** — Android used `YGNodeFreeRecursive(root)` (leaks orphans, double-free on inserted children). The `NodeBag` RAII + per-node `YGNodeFree` is now the only version.
3. **FetchEnvelope field-level drift** — today Android emits `statusText` but iOS does **not** (live drift: `RnwFetcher.kt:124` vs `.mm:546-551`). The envelope is now a concrete `FetchEnvelope` struct with ONE canonical `toJson()`; iOS is forced to supply `statusText`; the body-cap / content-type gate / header-lowercasing build rules are documented and applied by each transport, but the field set and serialization are single-sourced and pinned by a conformance test.
4. **Heap-config fork** — `bootRuntime` no longer forks on platform; `VmConfig{initHeap,maxHeap,bytecodeOnly}` is a value each adapter fills (iOS: 2MB/24MB/lean; Android: 0/0/full).
5. **Transport-timeout divergence** — iOS 6/7/no-wait vs Android call 6 / connect 5 / read 6 were hardcoded in each adapter. They are now a `TransportTimeouts` value derived from the pump deadline via `boundedBy()`, with `deadline > resourceTimeout` a stated invariant rather than an accident.

**Structural unification (no behavior change, removes hand-sync burden):**

6. **render/invoke uniformity** — both are `Dispatcher` methods; no more inlined-on-Android / factored-on-iOS asymmetry. The `{"width":..` opts literal is one `RenderOpts::toJson()`; the `const Value*` overload foot-gun comment exists once; console/scheduling install **mechanism** is unified on the portable JSI path (works on full and lean VMs).
7. **ConcurrencyGate scope correction** — the iOS semaphore is taken only around `loadAndRenderCore` today (`.mm:913`), leaving `render`/`invokeAction` ungated even though they boot a full runtime in the same ~30MB extension. The unified `GateGuard` wraps **all** runtime-booting methods, closing a pre-existing iOS over-cap latent bug.
8. **Reduced abstraction** — the bundle is a plain `shared_ptr<const jsi::Buffer>` passed to the `Dispatcher` (no `BundleSource` vtable, no per-method nullptr-branch); the only non-trivial buffer is the `mmapFile` free factory in the core. Hermes still auto-detects source vs bytecode from the buffer header.

**New behavior, explicitly flagged (NOT presented as extraction):**

9. **`bytecodeOnly` source-refusal** — no code refuses source on a lean VM today; iOS lets `evaluateJavaScript` throw deep (`.mm:700`). The core now performs a portable Hermes-magic-header check (`looksLikeHbc`) inside `boot()` and throws `BootError` *before* `evaluateJavaScript` when `bytecodeOnly && !looksLikeHbc`. This is net-new code.

**Surfaced but deliberately NOT claimed as fixed (the value lives above this layer or the gate is intentionally inert):**

10. **Deadline default** — `kDefaultDeadlineMs = 12000` unifies only the C++ `dl ? dl : default` fallback. The numbers the platforms actually pass are decided by the Swift caller (`RNWidgetRuntime.loadAndRender(deadlineMs: Int32 = 8000)`) and the Kotlin caller (`DEFAULT_DEADLINE_MS = 20_000`). Eliminating the drift end-to-end **requires aligning those two callers** to the shared constant (or exposing it through the ABI) — a stated follow-up, not done by the C++ constant alone.
11. **`os_proc_available_memory` budget** — today it is logged only, never read to abort a boot. This design keeps it **instrumentation-only by default** (`MemoryBudget* budget = nullptr`, no control-flow effect — matching today). The optional `MemoryBudget` hook is provided as the seam to add real gating later; no host wires it as part of this extraction, so a reader must not assume gating exists.

**Net:** ~1700 lines of duplicated core move into `rnwcore` (compiled twice, written once); each host drops to a ~130-line shim that (a) implements `Logger`/`HttpClient`/`ConcurrencyGate` (and optionally `MemoryBudget`) and (b) bridges its native entry points to `Dispatcher`. Two of the eleven items (deadline alignment, memory gating) explicitly require work outside the C++ layer and are called out as such rather than claimed.

Relevant files:
- `/Users/maxencehenneron/Documents/Projects/Appsent/@appsent-co/react-native-widget/android/src/main/cpp/HermesWidgetHost.cpp`
- `/Users/maxencehenneron/Documents/Projects/Appsent/@appsent-co/react-native-widget/ios/Sources/RNWidgetHost/RNWidgetHermesHost.mm`
- `/Users/maxencehenneron/Documents/Projects/Appsent/@appsent-co/react-native-widget/ios/Sources/RNWidgetHost/include/RNWidgetHermesHost.h`
- `/Users/maxencehenneron/Documents/Projects/Appsent/@appsent-co/react-native-widget/android/src/main/java/com/appsent/widget/RnwFetcher.kt` (envelope rewritten to the shared `FetchEnvelope` field set + `toJson()`; OkHttp timeouts sourced from `TransportTimeouts`)
- `/Users/maxencehenneron/Documents/Projects/Appsent/@appsent-co/react-native-widget/android/src/main/java/com/appsent/widget/HermesWidgetHost.kt` (`DEFAULT_DEADLINE_MS` must be aligned to `kDefaultDeadlineMs`)
- `/Users/maxencehenneron/Documents/Projects/Appsent/@appsent-co/react-native-widget/ios/Sources/RNWidget/RNWidgetRuntime.swift` (Swift `loadAndRender` default `8000` must be aligned to `kDefaultDeadlineMs`)
- `/Users/maxencehenneron/Documents/Projects/Appsent/@appsent-co/react-native-widget/android/src/main/cpp/CMakeLists.txt` (add the new `rnwcore/*.cpp` sources; keep linking `hermes-engine::hermesvm` / `ReactAndroid::jsi` / `ReactAndroid::reactnative`)
- `/Users/maxencehenneron/Documents/Projects/Appsent/@appsent-co/react-native-widget/test/yogaExecutorNode.mjs` (the IR→Yoga mapping the core must keep mirroring; add `test/fetchEnvelope.*` to pin the `FetchEnvelope` bytes)