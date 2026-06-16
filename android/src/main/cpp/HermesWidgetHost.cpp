// JNI host for the headless widget runtime. One-shot: every render boots a
// fresh Hermes runtime, evaluates the JS bundle, calls the registered render
// entry, and discards the runtime. A widget has no live JS at display time, so
// the JS tree is serialized to JSON and returned directly (string in, string
// out) — no TurboModules / UIManager / event bridge.
//
// All payloads cross JNI as byte[] (UTF-8), not jstring, so emoji and other
// supplementary-plane characters survive (JNI's GetStringUTFChars yields
// modified UTF-8 / CESU-8, which Hermes would misread).

#include <jni.h>
#include <android/log.h>

#include <jsi/jsi.h>

// This file is a thin JNI marshaling shim over the shared C++ core (rnwcore):
// byte[]<->std::string marshaling, the 4 JNI bridges, and the Android-private
// fetch transport (the OkHttpHttp HttpClient that JNI-up-calls RnwFetcher.kt,
// plus the process-global token table routing nativeFetchComplete to the right
// per-boot Mailbox). All runtime orchestration lives in rnwcore::Dispatcher.
// Android has no jetsam wall, so the PlatformHost's ConcurrencyGate stays nullptr
// (no concurrency cap).
#include "rnwcore/AsyncPump.h"      // Mailbox / LoadState / pumpLoad / settlePass
#include "rnwcore/BundleBuffer.h"
#include "rnwcore/Dispatcher.h"     // Dispatcher / RenderOpts / kDefaultDeadlineMs
#include "rnwcore/Errors.h"
#include "rnwcore/HostGlobals.h"
#include "rnwcore/PlatformHost.h"   // HttpClient / FetchEnvelope / TransportTimeouts
#include "rnwcore/Runtime.h"
#include "rnwcore/Yoga.h"

#include <atomic>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

namespace jsi = facebook::jsi;

#define LOG_TAG "RNWidgetHermes"
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)

namespace {

std::string toStdString(JNIEnv *env, jbyteArray arr) {
  if (arr == nullptr) {
    return {};
  }
  const jsize len = env->GetArrayLength(arr);
  std::string out(static_cast<size_t>(len), '\0');
  if (len > 0) {
    env->GetByteArrayRegion(arr, 0, len, reinterpret_cast<jbyte *>(&out[0]));
  }
  return out;
}

jbyteArray toByteArray(JNIEnv *env, const std::string &s) {
  jbyteArray arr = env->NewByteArray(static_cast<jsize>(s.size()));
  if (arr != nullptr && !s.empty()) {
    env->SetByteArrayRegion(
        arr, 0, static_cast<jsize>(s.size()),
        reinterpret_cast<const jbyte *>(s.data()));
  }
  return arr;
}

// The platform sink rnwcore::installConsole routes through. Messages reach
// `adb logcat -s RNWidgetHermes`: Warn -> ANDROID_LOG_WARN, Error ->
// ANDROID_LOG_ERROR, everything else (Log/Info) -> ANDROID_LOG_INFO. mark() is
// a no-op (Android has no jetsam memory probe).
struct AndroidLogger : rnwcore::Logger {
  void log(Level level, const std::string &message) override {
    int prio = ANDROID_LOG_INFO;
    if (level == Level::Warn) {
      prio = ANDROID_LOG_WARN;
    } else if (level == Level::Error) {
      prio = ANDROID_LOG_ERROR;
    }
    __android_log_print(prio, LOG_TAG, "%s", message.c_str());
  }
};

// OkHttpHttp implements the rnwcore::HttpClient transport (OkHttp via RnwFetcher).
// start()/cancelAll() are OWNER-THREAD-ONLY per the HttpClient contract (start
// runs inside the __RNW_FETCH host fn; cancelAll runs in ~RuntimeCradle, both on
// the owner thread) — so caching the owner JNIEnv* is SAFE (a JNIEnv* is
// thread-local and UB to touch off its thread; we never call start/cancelAll off
// the owner thread). The completion comes back asynchronously on an OkHttp
// dispatcher thread via the static nativeFetchComplete down-call (below), which
// routes the envelope bytes to the right Mailbox by token — POD-only, never JSI.
//
// The token is needed because a static JNI method has no captured state, so it
// keys into the process-global g_table. The core hands us a shared_ptr<Mailbox>;
// we register token -> weak(mbx) so the off-thread completion can find it.
struct OkHttpHttp;  // fwd (g_table maps tokens to mailboxes, defined below)

// Process-global routing: the token table routes nativeFetchComplete(token,...)
// to the right per-boot Mailbox; a weak_ptr so a completion after teardown is a
// harmless no-op. The RnwFetcher up-call handles are resolved exactly once
// (std::call_once below), on whichever owner thread gets there first (every owner
// thread has Java frames, so FindClass uses the app classloader and resolves
// com.appsent.widget.RnwFetcher).
std::atomic<uint64_t> g_nextToken{1};
std::mutex g_tableMtx;
std::unordered_map<uint64_t, std::weak_ptr<rnwcore::Mailbox>> g_table;

// RnwFetcher up-call handles, published exactly once via std::call_once so
// concurrent boots can't race the lazy init (a torn read of the non-atomic
// handles, or NewGlobalRef'ing the class twice -> a leaked jclass GlobalRef).
// jclass is a global ref (stable across threads); jmethodIDs are valid
// process-wide once resolved. g_fetcherReady gates every read so a caller never
// observes a half-published class/method.
std::once_flag g_fetcherOnce;
bool g_fetcherReady = false;
jclass g_fetcherClass = nullptr;
jmethodID g_fetcherStart = nullptr;
jmethodID g_fetcherCancel = nullptr;

// Resolve & cache the RnwFetcher up-call handles on the owner thread, exactly
// once process-wide. The owner thread entered native through a Java method, so
// FindClass uses the app classloader and resolves com.appsent.widget.RnwFetcher.
// std::call_once both serializes concurrent first-callers AND establishes the
// happens-before so a later reader sees the fully-published handles.
bool ensureFetcher(JNIEnv *env) {
  std::call_once(g_fetcherOnce, [env]() {
    jclass local = env->FindClass("com/appsent/widget/RnwFetcher");
    if (local == nullptr) {
      env->ExceptionClear();
      return;  // g_fetcherReady stays false; the flag is consumed, no retry
    }
    jclass global = static_cast<jclass>(env->NewGlobalRef(local));
    env->DeleteLocalRef(local);
    jmethodID start = env->GetStaticMethodID(
        global, "start", "(JJLjava/lang/String;Ljava/lang/String;)V");
    jmethodID cancel = env->GetStaticMethodID(global, "cancelAll", "(J)V");
    if (start == nullptr || cancel == nullptr) {
      env->ExceptionClear();
      env->DeleteGlobalRef(global);  // don't leak the GlobalRef on a partial init
      return;
    }
    // Publish method handles before the class + the ready gate, so any reader
    // that observes g_fetcherReady also observes valid start/cancel handles.
    g_fetcherStart = start;
    g_fetcherCancel = cancel;
    g_fetcherClass = global;
    g_fetcherReady = true;
  });
  return g_fetcherReady;
}

struct OkHttpHttp : rnwcore::HttpClient {
  uint64_t token = 0;       // routes the static nativeFetchComplete
  JNIEnv *ownerEnv = nullptr;  // owner-thread env (cached — see contract above)

  // Owner thread. Register token -> weak(mailbox) so the off-thread completion
  // can route back, then JNI-up-call RnwFetcher.start(token, reqId, url, opts).
  // If the bridge is unavailable, deliver a failure envelope so the pending
  // still resolves (the JS fetch polyfill maps ok:false to a thrown Error).
  void start(uint64_t reqId, const std::string &url, const std::string &optsJson,
             std::shared_ptr<rnwcore::Mailbox> mailbox) override {
    {
      std::lock_guard<std::mutex> lk(g_tableMtx);
      g_table[token] = mailbox;  // weak_ptr; routes nativeFetchComplete
    }
    if (ownerEnv == nullptr || !ensureFetcher(ownerEnv)) {
      mailbox->deliver(
          reqId, rnwcore::FetchEnvelope::errorJson("fetch bridge unavailable"));
      return;
    }
    jstring jurl = ownerEnv->NewStringUTF(url.c_str());
    jstring jopts = ownerEnv->NewStringUTF(optsJson.c_str());
    ownerEnv->CallStaticVoidMethod(g_fetcherClass, g_fetcherStart,
                                   static_cast<jlong>(token),
                                   static_cast<jlong>(reqId), jurl, jopts);
    if (ownerEnv->ExceptionCheck()) ownerEnv->ExceptionClear();
    ownerEnv->DeleteLocalRef(jurl);
    ownerEnv->DeleteLocalRef(jopts);
  }

  // Owner thread (RAII teardown via ~RuntimeCradle). Late completions after this
  // are harmless no-ops (the mailbox is already !alive; the token may also be
  // erased by the caller after the cradle is destroyed).
  void cancelAll() override {
    // Only reach the handles once they're fully published (g_fetcherReady set
    // under call_once). If start() never resolved them, there's nothing to cancel.
    if (ownerEnv == nullptr || !g_fetcherReady || g_fetcherClass == nullptr ||
        g_fetcherCancel == nullptr) {
      return;
    }
    ownerEnv->CallStaticVoidMethod(g_fetcherClass, g_fetcherCancel,
                                   static_cast<jlong>(token));
    if (ownerEnv->ExceptionCheck()) ownerEnv->ExceptionClear();
  }
};

// Boot ONCE, run the async data loader (pumping fetch completions on this
// thread), then run the SYNCHRONOUS render with the loaded data injected as the
// 4th `data` arg. One Hermes boot for load + render. Never throws past here.
//
// Wires the Android-private bits (the OkHttpHttp transport with its cached owner
// JNIEnv* + token, and the g_table routing) and delegates to
// rnwcore::Dispatcher::loadAndRender. The Dispatcher owns the cradle (and runs
// the ordered teardown) for the duration of the call; the token is erased AFTER
// it returns — teardown has already marked the mailbox dead, so a late completion
// is dropped whether or not the token is still in the table.
std::string loadAndRenderCore(std::string bundle, const std::string &props,
                              const std::string &name, double width,
                              double height, const std::string &storage,
                              const std::string &ctxJson, int deadlineMs,
                              JNIEnv *ownerEnv) {
  // The OkHttp transport. The owner JNIEnv* is cached — SAFE because
  // start()/cancelAll() are owner-thread-only.
  OkHttpHttp http;
  http.token = g_nextToken.fetch_add(1);
  http.ownerEnv = ownerEnv;

  static AndroidLogger logger;  // stateless logcat sink; reused per boot

  rnwcore::PlatformHost host;
  host.logger = &logger;
  host.http = &http;
  host.gate = nullptr;  // Android has no 30MB wall — no concurrency cap
  // VmConfig{} (0/0) leaves Hermes' GC defaults untouched (no GCConfig).
  host.vm = rnwcore::VmConfig{};
  // Bounded transport timeouts derived from the pump deadline (resource < dl).
  // The OkHttpHttp transport honors them through RnwFetcher.kt.
  host.transport = rnwcore::TransportTimeouts::boundedBy(deadlineMs);

  rnwcore::Dispatcher d(rnwcore::bufferFromBytes(std::move(bundle)), host);
  std::string result =
      d.loadAndRender(props, rnwcore::RenderOpts{width, height, name}, storage,
                      ctxJson, deadlineMs);

  // Erase this boot's token from the routing table (the Dispatcher has already
  // run the cradle's ordered teardown, so any in-flight completion is dropped).
  {
    std::lock_guard<std::mutex> lk(g_tableMtx);
    g_table.erase(http.token);
  }
  return result;
}

}  // namespace

extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_appsent_widget_HermesWidgetHost_nativeRender(
    JNIEnv *env, jobject /*thiz*/, jbyteArray bundleBytes,
    jbyteArray propsBytes, jbyteArray widgetNameBytes, jint widthDp,
    jint heightDp, jbyteArray storageBytes) {
  std::string bundle = toStdString(env, bundleBytes);
  const std::string props = toStdString(env, propsBytes);
  const std::string widgetName = toStdString(env, widgetNameBytes);
  const std::string storage = toStdString(env, storageBytes);

  // Build a PlatformHost (logcat logger, no http, no gate, Hermes GC defaults)
  // and delegate to the shared rnwcore::Dispatcher, which owns the entry lookup,
  // the render call, and error-card production.
  static AndroidLogger logger;  // stateless logcat sink; reused per boot
  rnwcore::PlatformHost host;
  host.logger = &logger;
  host.gate = nullptr;          // Android has no 30MB wall — no concurrency cap
  host.vm = rnwcore::VmConfig{};  // defaults: initHeap 0, maxHeap 0

  rnwcore::Dispatcher d(rnwcore::bufferFromBytes(std::move(bundle)), host);
  std::string result = d.render(
      props,
      rnwcore::RenderOpts{(double)widthDp, (double)heightDp, widgetName},
      storage);
  return toByteArray(env, result);
}

extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_appsent_widget_HermesWidgetHost_nativeInvokeAction(
    JNIEnv *env, jobject /*thiz*/, jbyteArray bundleBytes,
    jbyteArray nameBytes, jbyteArray paramsBytes, jbyteArray storageBytes) {
  std::string bundle = toStdString(env, bundleBytes);
  const std::string name = toStdString(env, nameBytes);
  const std::string params = toStdString(env, paramsBytes);
  const std::string storage = toStdString(env, storageBytes);

  // Build a PlatformHost (logcat logger, no http, no gate, Hermes GC defaults)
  // and delegate to the shared rnwcore::Dispatcher, which owns the
  // __RNW_ACTIONS.invoke lookup, the {ok,...} envelope, and action-error output.
  static AndroidLogger logger;  // stateless logcat sink; reused per boot
  rnwcore::PlatformHost host;
  host.logger = &logger;
  host.gate = nullptr;          // Android has no 30MB wall — no concurrency cap
  host.vm = rnwcore::VmConfig{};  // defaults: initHeap 0, maxHeap 0

  rnwcore::Dispatcher d(rnwcore::bufferFromBytes(std::move(bundle)), host);
  std::string result = d.invokeAction(name, params, storage);
  return toByteArray(env, result);
}

// Read a widget's declarative refresh policy. Boots a render-style Hermes (no
// http / no load state — reading the policy registry is a pure sync call) and
// calls rnwcore::Dispatcher::policy, which invokes __RNW_WIDGET_POLICY(widgetName)
// and returns the RefreshPolicy JSON (or {"kind":"never"} on any failure).
// RefreshScheduler.kt maps the result to a WorkManager request.
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_appsent_widget_HermesWidgetHost_nativeReadPolicy(
    JNIEnv *env, jobject /*thiz*/, jbyteArray bundleBytes,
    jbyteArray widgetNameBytes) {
  std::string bundle = toStdString(env, bundleBytes);
  const std::string widgetName = toStdString(env, widgetNameBytes);

  static AndroidLogger logger;  // stateless logcat sink; reused per boot
  rnwcore::PlatformHost host;
  host.logger = &logger;
  host.gate = nullptr;          // Android has no 30MB wall — no concurrency cap
  host.vm = rnwcore::VmConfig{};  // defaults: initHeap 0, maxHeap 0

  rnwcore::Dispatcher d(rnwcore::bufferFromBytes(std::move(bundle)), host);
  std::string result = d.policy(widgetName);
  return toByteArray(env, result);
}

// Load (async fetch pump) + render in one Hermes boot. The calling JVM thread
// (a WorkManager Worker / background thread) OWNS the runtime and runs the whole
// pipeline inline, blocking-with-deadline on the pump — fine off the main thread.
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_appsent_widget_HermesWidgetHost_nativeLoadAndRender(
    JNIEnv *env, jobject /*thiz*/, jbyteArray bundleBytes, jbyteArray propsBytes,
    jbyteArray widgetNameBytes, jint widthDp, jint heightDp,
    jbyteArray storageBytes, jbyteArray ctxBytes, jint deadlineMs) {
  std::string bundle = toStdString(env, bundleBytes);
  const std::string props = toStdString(env, propsBytes);
  const std::string widgetName = toStdString(env, widgetNameBytes);
  const std::string storage = toStdString(env, storageBytes);
  const std::string ctx = toStdString(env, ctxBytes);
  const std::string result =
      loadAndRenderCore(std::move(bundle), props, widgetName, widthDp, heightDp,
                        storage, ctx, deadlineMs, env);
  return toByteArray(env, result);
}

// Called from an OkHttp dispatcher thread (RnwFetcher.kt) when a request
// completes. POD-only: route the envelope bytes to the per-boot Mailbox by token
// and notify the owner thread's pump via the core's Mailbox::deliver helper.
// NEVER touches JSI. Late completions (after teardown) are dropped: the mailbox
// is already !alive, or its token has been erased from g_table.
extern "C" JNIEXPORT void JNICALL
Java_com_appsent_widget_RnwFetcher_nativeFetchComplete(
    JNIEnv *env, jclass /*clazz*/, jlong token, jlong id,
    jbyteArray envelopeBytes) {
  std::string payload = toStdString(env, envelopeBytes);
  std::shared_ptr<rnwcore::Mailbox> mbx;
  {
    std::lock_guard<std::mutex> lk(g_tableMtx);
    auto it = g_table.find(static_cast<uint64_t>(token));
    if (it != g_table.end()) mbx = it->second.lock();
  }
  if (!mbx) return;  // the boot is gone; drop the late completion
  mbx->deliver(static_cast<uint64_t>(id), std::move(payload));
}
