// JNI host for the headless widget runtime. One-shot: every render/action
// boots a fresh Hermes runtime, evaluates the JS/HBC bundle, calls the
// registered entry, and discards the runtime.
//
// All payloads cross JNI as byte[] (UTF-8), not jstring, so emoji and other
// supplementary-plane characters survive (JNI's GetStringUTFChars yields
// modified UTF-8 / CESU-8, which Hermes would misread).

#include <jni.h>
#include <sys/system_properties.h>
#include <android/log.h>

#include "rnwcore/AsyncPump.h"
#include "rnwcore/BundleBuffer.h"
#include "rnwcore/Dispatcher.h"
#include "rnwcore/Errors.h"
#include "rnwcore/PlatformHost.h"

#include <atomic>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

namespace {

constexpr auto kLogTag = "RNWidgetHermes";

// Gates JS console.* forwarding to Android logcat in release builds so
// sensitive user/WidgetStorage logs never leak into production system logs.
// Seeded from HermesWidgetHost via ReactWidgetCenterEngine.isDebuggable().
std::atomic<bool> g_debuggable{false};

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

// Package a rnwcore::RenderResult as a byte[][] for JNI:
//   [0] = treeJson bytes
//   [1] = policyJson bytes
//   [2] = error bytes (null when res.ok == true)
//   [3..3+N-1] = responsive sizeTrees[0..N-1] bytes (when !res.sizeTrees.empty())
// Avoids double-escaping treeJson through a second JSON layer.
jobjectArray toRenderResultArray(JNIEnv *env,
                                 const rnwcore::RenderResult &res) {
  jclass byteArrayClass = env->FindClass("[B");
  if (byteArrayClass == nullptr) {
    return nullptr;
  }
  const jsize totalLen = static_cast<jsize>(3 + res.sizeTrees.size());
  jobjectArray out = env->NewObjectArray(totalLen, byteArrayClass, nullptr);
  env->DeleteLocalRef(byteArrayClass);
  if (out == nullptr) {
    return nullptr;
  }
  jbyteArray treeArr = toByteArray(env, res.treeJson);
  jbyteArray policyArr = toByteArray(env, res.policyJson);
  env->SetObjectArrayElement(out, 0, treeArr);
  env->SetObjectArrayElement(out, 1, policyArr);
  if (treeArr != nullptr) env->DeleteLocalRef(treeArr);
  if (policyArr != nullptr) env->DeleteLocalRef(policyArr);
  if (!res.ok) {
    jbyteArray errArr = toByteArray(
        env, res.error.empty() ? std::string("widget render failed") : res.error);
    env->SetObjectArrayElement(out, 2, errArr);
    if (errArr != nullptr) env->DeleteLocalRef(errArr);
  }
  for (size_t i = 0; i < res.sizeTrees.size(); ++i) {
    jbyteArray variantArr = toByteArray(env, res.sizeTrees[i]);
    env->SetObjectArrayElement(out, static_cast<jsize>(3 + i), variantArr);
    if (variantArr != nullptr) env->DeleteLocalRef(variantArr);
  }
  return out;
}

std::vector<rnwcore::RenderSizeVariant> extractSizeVariants(
    JNIEnv *env, jintArray sizeDims, jobjectArray sizeFamilies) {
  std::vector<rnwcore::RenderSizeVariant> variants;
  if (sizeDims == nullptr) return variants;
  const jsize dimCount = env->GetArrayLength(sizeDims);
  const jsize count = dimCount / 2;
  if (count <= 0) return variants;
  std::vector<jint> dims(static_cast<size_t>(count * 2));
  env->GetIntArrayRegion(sizeDims, 0, count * 2, dims.data());
  const jsize famCount = sizeFamilies ? env->GetArrayLength(sizeFamilies) : 0;
  variants.reserve(static_cast<size_t>(count));
  for (jsize i = 0; i < count; ++i) {
    rnwcore::RenderSizeVariant v;
    v.width = static_cast<double>(dims[static_cast<size_t>(i * 2)]);
    v.height = static_cast<double>(dims[static_cast<size_t>(i * 2 + 1)]);
    if (sizeFamilies != nullptr && i < famCount) {
      jbyteArray famBytes =
          static_cast<jbyteArray>(env->GetObjectArrayElement(sizeFamilies, i));
      if (famBytes != nullptr) {
        v.family = toStdString(env, famBytes);
        env->DeleteLocalRef(famBytes);
      }
    }
    variants.push_back(std::move(v));
  }
  return variants;
}

// Convert UTF-8 std::string to jstring safely via String(byte[], "UTF-8") so
// emoji / supplementary-plane characters survive JNI string construction.
jstring toJStringUtf8(JNIEnv *env, const std::string &s) {
  static std::once_flag s_strOnce;
  static jclass s_strClass = nullptr;
  static jmethodID s_strCtor = nullptr;
  static jstring s_utf8 = nullptr;
  std::call_once(s_strOnce, [env]() {
    jclass local = env->FindClass("java/lang/String");
    if (local == nullptr) {
      env->ExceptionClear();
      return;
    }
    s_strClass = static_cast<jclass>(env->NewGlobalRef(local));
    env->DeleteLocalRef(local);
    s_strCtor = env->GetMethodID(s_strClass, "<init>", "([BLjava/lang/String;)V");
    jstring localUtf8 = env->NewStringUTF("UTF-8");
    if (localUtf8 != nullptr) {
      s_utf8 = static_cast<jstring>(env->NewGlobalRef(localUtf8));
      env->DeleteLocalRef(localUtf8);
    }
    if (env->ExceptionCheck()) env->ExceptionClear();
  });
  if (s_strClass == nullptr || s_strCtor == nullptr || s_utf8 == nullptr) {
    return env->NewStringUTF(s.c_str());
  }
  jbyteArray bytes = toByteArray(env, s);
  jstring result = static_cast<jstring>(
      env->NewObject(s_strClass, s_strCtor, bytes, s_utf8));
  if (bytes != nullptr) env->DeleteLocalRef(bytes);
  if (env->ExceptionCheck()) {
    env->ExceptionClear();
    return env->NewStringUTF("");
  }
  return result;
}

// Platform log sink. In debuggable builds forwards console.* to logcat; in
// release builds suppresses JS console.* output to prevent leaking user or
// WidgetStorage payloads to system logs.
struct AndroidLogger : rnwcore::Logger {
  void log(Level level, const std::string &message) override {
    if (!g_debuggable.load(std::memory_order_relaxed)) {
      return;
    }
    int prio = ANDROID_LOG_INFO;
    if (level == Level::Warn) {
      prio = ANDROID_LOG_WARN;
    } else if (level == Level::Error) {
      prio = ANDROID_LOG_ERROR;
    }
    __android_log_print(prio, kLogTag, "%s", message.c_str());
  }
};

// --- Native StaticLayout text measurer JNI up-call --------------------------
std::once_flag g_measurerOnce;
bool g_measurerReady = false;
jclass g_measurerClass = nullptr;
jmethodID g_measurerMethod = nullptr;

bool ensureTextMeasurer(JNIEnv *env) {
  std::call_once(g_measurerOnce, [env]() {
    jclass local = env->FindClass("com/appsent/widget/RnwTextMeasurer");
    if (local == nullptr) {
      env->ExceptionClear();
      return;
    }
    jclass global = static_cast<jclass>(env->NewGlobalRef(local));
    env->DeleteLocalRef(local);
    jmethodID method = env->GetStaticMethodID(
        global, "measure", "(Ljava/lang/String;FLjava/lang/String;Ljava/lang/String;FIFFIFI)[F");
    if (method == nullptr) {
      env->ExceptionClear();
      env->DeleteGlobalRef(global);
      return;
    }
    g_measurerMethod = method;
    g_measurerClass = global;
    g_measurerReady = true;
  });
  return g_measurerReady;
}

// Owner-thread-only: YGNodeCalculateLayout invokes measure() synchronously
// during runtime.render on the exact thread that entered JNI.
struct AndroidTextMeasurer : rnwcore::TextMeasurer {
  JNIEnv *ownerEnv = nullptr;

  rnwcore::MeasuredSize measure(const rnwcore::TextMeasureRequest &req,
                                float width, rnwcore::MeasureMode widthMode,
                                float height,
                                rnwcore::MeasureMode heightMode) override {
    if (ownerEnv == nullptr || !ensureTextMeasurer(ownerEnv)) {
      return rnwcore::MeasuredSize{0.0f, 0.0f};
    }
    jstring jText = toJStringUtf8(ownerEnv, req.text);
    jstring jRuns = req.textRunsJSON.empty() ? nullptr : toJStringUtf8(ownerEnv, req.textRunsJSON);
    jstring jWeight =
        req.fontWeight.empty() ? nullptr : toJStringUtf8(ownerEnv, req.fontWeight);
    jfloatArray out = static_cast<jfloatArray>(ownerEnv->CallStaticObjectMethod(
        g_measurerClass, g_measurerMethod, jText, static_cast<jfloat>(req.fontSize),
        jWeight, jRuns, static_cast<jfloat>(req.lineHeight),
        static_cast<jint>(req.numberOfLines), static_cast<jfloat>(req.fontScale),
        static_cast<jfloat>(width), static_cast<jint>(widthMode),
        static_cast<jfloat>(height), static_cast<jint>(heightMode)));
    if (jText != nullptr) ownerEnv->DeleteLocalRef(jText);
    if (jRuns) ownerEnv->DeleteLocalRef(jRuns);
    if (jWeight != nullptr) ownerEnv->DeleteLocalRef(jWeight);
    if (ownerEnv->ExceptionCheck()) {
      ownerEnv->ExceptionClear();
      if (out != nullptr) ownerEnv->DeleteLocalRef(out);
      return rnwcore::MeasuredSize{0.0f, 0.0f};
    }
    rnwcore::MeasuredSize result{0.0f, 0.0f};
    if (out != nullptr && ownerEnv->GetArrayLength(out) >= 2) {
      jfloat dims[2] = {0.0f, 0.0f};
      ownerEnv->GetFloatArrayRegion(out, 0, 2, dims);
      result.width = dims[0];
      result.height = dims[1];
    }
    if (out != nullptr) ownerEnv->DeleteLocalRef(out);
    return result;
  }
};

// --- OkHttp fetch transport JNI up-call -------------------------------------
std::atomic<uint64_t> g_nextToken{1};
std::mutex g_mailboxesMutex;
std::unordered_map<uint64_t, std::weak_ptr<rnwcore::Mailbox>> g_mailboxes;

std::once_flag g_fetcherOnce;
bool g_fetcherReady = false;
jclass g_fetcherClass = nullptr;
jmethodID g_fetcherStart = nullptr;
jmethodID g_fetcherCancel = nullptr;

bool ensureFetcher(JNIEnv *env) {
  std::call_once(g_fetcherOnce, [env]() {
    jclass local = env->FindClass("com/appsent/widget/RnwFetcher");
    if (local == nullptr) {
      env->ExceptionClear();
      return;
    }
    jclass global = static_cast<jclass>(env->NewGlobalRef(local));
    env->DeleteLocalRef(local);
    jmethodID start = env->GetStaticMethodID(
        global, "start", "(JJLjava/lang/String;Ljava/lang/String;)V");
    jmethodID cancel = env->GetStaticMethodID(global, "cancelAll", "(J)V");
    if (start == nullptr || cancel == nullptr) {
      env->ExceptionClear();
      env->DeleteGlobalRef(global);
      return;
    }
    g_fetcherStart = start;
    g_fetcherCancel = cancel;
    g_fetcherClass = global;
    g_fetcherReady = true;
  });
  return g_fetcherReady;
}

struct OkHttpClient : rnwcore::HttpClient {
  explicit OkHttpClient(JNIEnv *env) : ownerEnv(env) {}
  OkHttpClient(const OkHttpClient &) = delete;
  OkHttpClient &operator=(const OkHttpClient &) = delete;

  ~OkHttpClient() override {
    if (!registered) return;
    std::lock_guard<std::mutex> lock(g_mailboxesMutex);
    g_mailboxes.erase(token);
  }

  const uint64_t token = g_nextToken.fetch_add(1);
  JNIEnv *const ownerEnv;
  bool registered = false;

  void start(uint64_t reqId, const std::string &url, const std::string &optsJson,
             std::shared_ptr<rnwcore::Mailbox> mailbox) override {
    if (ownerEnv == nullptr || !ensureFetcher(ownerEnv)) {
      mailbox->deliver(
          reqId, rnwcore::errorEnvelopeJson("fetch bridge unavailable"));
      return;
    }
    if (!registered) {
      std::lock_guard<std::mutex> lock(g_mailboxesMutex);
      g_mailboxes[token] = mailbox;
      registered = true;
    }
    jstring jurl = toJStringUtf8(ownerEnv, url);
    jstring jopts = toJStringUtf8(ownerEnv, optsJson);
    ownerEnv->CallStaticVoidMethod(g_fetcherClass, g_fetcherStart,
                                   static_cast<jlong>(token),
                                   static_cast<jlong>(reqId), jurl, jopts);
    if (ownerEnv->ExceptionCheck()) ownerEnv->ExceptionClear();
    if (jurl != nullptr) ownerEnv->DeleteLocalRef(jurl);
    if (jopts != nullptr) ownerEnv->DeleteLocalRef(jopts);
  }

  void cancelAll() override {
    if (!registered) return;
    ownerEnv->CallStaticVoidMethod(g_fetcherClass, g_fetcherCancel,
                                   static_cast<jlong>(token));
    if (ownerEnv->ExceptionCheck()) ownerEnv->ExceptionClear();
  }
};

// Keep per-call adapters alive until the dispatcher finishes tearing down its VM.
struct AndroidSession {
  AndroidLogger logger;
  AndroidTextMeasurer measurer;
  std::optional<OkHttpClient> http;
  rnwcore::PlatformHost host;
  rnwcore::Dispatcher dispatcher;

  AndroidSession(JNIEnv *env, jbyteArray bundle, int deadlineMs = 0)
      : dispatcher(rnwcore::bufferFromBytes(toStdString(env, bundle)), host) {
    host.logger = &logger;
    measurer.ownerEnv = env;
    host.textMeasurer = &measurer;
    if (deadlineMs > 0) {
      host.http = &http.emplace(env);
      host.transport = rnwcore::TransportTimeouts::boundedBy(deadlineMs);
    }
  }
};

rnwcore::RenderOpts renderOptions(JNIEnv *env, jbyteArray widgetName,
                                  jint width, jint height,
                                  jbyteArray colorScheme = nullptr,
                                  jfloat fontScale = 0,
                                  jbyteArray family = nullptr,
                                  jbyteArray config = nullptr,
                                  jintArray sizeDims = nullptr,
                                  jobjectArray sizeFamilies = nullptr) {
  rnwcore::RenderOpts opts;
  opts.widgetName = toStdString(env, widgetName);
  opts.width = width;
  opts.height = height;
  opts.colorScheme = toStdString(env, colorScheme);
  opts.fontScale = fontScale;
  opts.platform = "android";
  char release[PROP_VALUE_MAX] = {};
  __system_property_get("ro.build.version.release", release);
  opts.osVersion = release;
  opts.family = toStdString(env, family);
  opts.configJson = toStdString(env, config);
  opts.sizes = extractSizeVariants(env, sizeDims, sizeFamilies);
  // Keep the current appearance first for previews and single-tree callers.
  // The second batch reuses the same loader data and JS runtime.
  const size_t count = opts.sizes.size();
  opts.sizes.reserve(count * 2);
  for (size_t index = 0; index < count; ++index) {
    auto alternate = opts.sizes[index];
    alternate.colorScheme = opts.colorScheme == "dark" ? "light" : "dark";
    opts.sizes.push_back(std::move(alternate));
  }
  return opts;
}

}  // namespace

extern "C" JNIEXPORT void JNICALL
Java_com_appsent_widget_HermesWidgetHost_nativeSetDebuggable(
    JNIEnv * /*env*/, jobject /*thiz*/, jboolean debuggable) {
  g_debuggable.store(debuggable == JNI_TRUE, std::memory_order_relaxed);
}

extern "C" JNIEXPORT jobjectArray JNICALL
Java_com_appsent_widget_HermesWidgetHost_nativeRenderWithPolicy(
    JNIEnv *env, jobject /*thiz*/, jbyteArray bundleBytes,
    jbyteArray propsBytes, jbyteArray widgetNameBytes, jint widthDp,
    jint heightDp, jbyteArray storageBytes, jbyteArray colorSchemeBytes,
    jfloat fontScale) {
  AndroidSession session(env, bundleBytes);
  auto opts = renderOptions(
      env, widgetNameBytes, widthDp, heightDp, colorSchemeBytes, fontScale);
  return toRenderResultArray(env, session.dispatcher.renderWithPolicy(
      toStdString(env, propsBytes), opts, toStdString(env, storageBytes)));
}

extern "C" JNIEXPORT jobjectArray JNICALL
Java_com_appsent_widget_HermesWidgetHost_nativeRenderWithPolicyEx(
    JNIEnv *env, jobject /*thiz*/, jbyteArray bundleBytes,
    jbyteArray propsBytes, jbyteArray widgetNameBytes, jint widthDp,
    jint heightDp, jbyteArray storageBytes, jbyteArray colorSchemeBytes,
    jfloat fontScale, jbyteArray familyBytes, jbyteArray configBytes,
    jintArray sizeDims, jobjectArray sizeFamilies) {
  AndroidSession session(env, bundleBytes);
  auto opts = renderOptions(
      env, widgetNameBytes, widthDp, heightDp, colorSchemeBytes, fontScale,
      familyBytes, configBytes, sizeDims, sizeFamilies);
  return toRenderResultArray(env, session.dispatcher.renderWithPolicy(
      toStdString(env, propsBytes), opts, toStdString(env, storageBytes)));
}

extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_appsent_widget_HermesWidgetHost_nativeRender(
    JNIEnv *env, jobject /*thiz*/, jbyteArray bundleBytes,
    jbyteArray propsBytes, jbyteArray widgetNameBytes, jint widthDp,
    jint heightDp, jbyteArray storageBytes) {
  AndroidSession session(env, bundleBytes);
  auto opts = renderOptions(env, widgetNameBytes, widthDp, heightDp);
  return toByteArray(env, session.dispatcher.render(
      toStdString(env, propsBytes), opts, toStdString(env, storageBytes)));
}

extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_appsent_widget_HermesWidgetHost_nativeInvokeAction(
    JNIEnv *env, jobject /*thiz*/, jbyteArray bundleBytes,
    jbyteArray nameBytes, jbyteArray paramsBytes, jbyteArray storageBytes,
    jint deadlineMs) {
  const int deadline = deadlineMs > 0 ? deadlineMs : rnwcore::kDefaultActionDeadlineMs;
  AndroidSession session(env, bundleBytes, deadline);
  return toByteArray(env, session.dispatcher.invokeAction(
      toStdString(env, nameBytes), toStdString(env, paramsBytes),
      toStdString(env, storageBytes), deadline));
}

extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_appsent_widget_HermesWidgetHost_nativeReadPolicy(
    JNIEnv *env, jobject /*thiz*/, jbyteArray bundleBytes,
    jbyteArray widgetNameBytes) {
  AndroidSession session(env, bundleBytes);
  return toByteArray(env, session.dispatcher.policy(toStdString(env, widgetNameBytes)));
}

extern "C" JNIEXPORT jobjectArray JNICALL
Java_com_appsent_widget_HermesWidgetHost_nativeLoadAndRenderWithPolicy(
    JNIEnv *env, jobject /*thiz*/, jbyteArray bundleBytes,
    jbyteArray propsBytes, jbyteArray widgetNameBytes, jint widthDp,
    jint heightDp, jbyteArray storageBytes, jbyteArray ctxBytes,
    jbyteArray colorSchemeBytes, jfloat fontScale, jint deadlineMs) {
  const int deadline = deadlineMs > 0 ? deadlineMs : rnwcore::kDefaultDeadlineMs;
  AndroidSession session(env, bundleBytes, deadline);
  auto opts = renderOptions(
      env, widgetNameBytes, widthDp, heightDp, colorSchemeBytes, fontScale);
  return toRenderResultArray(env, session.dispatcher.loadAndRenderWithPolicy(
      toStdString(env, propsBytes), opts, toStdString(env, storageBytes),
      toStdString(env, ctxBytes), deadline));
}

extern "C" JNIEXPORT jobjectArray JNICALL
Java_com_appsent_widget_HermesWidgetHost_nativeLoadAndRenderWithPolicyEx(
    JNIEnv *env, jobject /*thiz*/, jbyteArray bundleBytes,
    jbyteArray propsBytes, jbyteArray widgetNameBytes, jint widthDp,
    jint heightDp, jbyteArray storageBytes, jbyteArray ctxBytes,
    jbyteArray colorSchemeBytes, jfloat fontScale, jbyteArray familyBytes,
    jbyteArray configBytes, jintArray sizeDims, jobjectArray sizeFamilies,
    jint deadlineMs) {
  const int deadline = deadlineMs > 0 ? deadlineMs : rnwcore::kDefaultDeadlineMs;
  AndroidSession session(env, bundleBytes, deadline);
  auto opts = renderOptions(
      env, widgetNameBytes, widthDp, heightDp, colorSchemeBytes, fontScale,
      familyBytes, configBytes, sizeDims, sizeFamilies);
  return toRenderResultArray(env, session.dispatcher.loadAndRenderWithPolicy(
      toStdString(env, propsBytes), opts, toStdString(env, storageBytes),
      toStdString(env, ctxBytes), deadline));
}

extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_appsent_widget_HermesWidgetHost_nativeLoadAndRender(
    JNIEnv *env, jobject /*thiz*/, jbyteArray bundleBytes, jbyteArray propsBytes,
    jbyteArray widgetNameBytes, jint widthDp, jint heightDp,
    jbyteArray storageBytes, jbyteArray ctxBytes, jint deadlineMs) {
  const int deadline = deadlineMs > 0 ? deadlineMs : rnwcore::kDefaultDeadlineMs;
  AndroidSession session(env, bundleBytes, deadline);
  auto opts = renderOptions(env, widgetNameBytes, widthDp, heightDp);
  return toByteArray(env, session.dispatcher.loadAndRender(
      toStdString(env, propsBytes), opts, toStdString(env, storageBytes),
      toStdString(env, ctxBytes), deadline));
}

extern "C" JNIEXPORT void JNICALL
Java_com_appsent_widget_RnwFetcher_nativeFetchComplete(
    JNIEnv *env, jclass /*clazz*/, jlong token, jlong id,
    jbyteArray envelopeBytes) {
  std::string payload = toStdString(env, envelopeBytes);
  std::shared_ptr<rnwcore::Mailbox> mailbox;
  {
    std::lock_guard<std::mutex> lock(g_mailboxesMutex);
    auto it = g_mailboxes.find(static_cast<uint64_t>(token));
    if (it != g_mailboxes.end()) mailbox = it->second.lock();
  }
  if (!mailbox) return;
  mailbox->deliver(static_cast<uint64_t>(id), std::move(payload));
}
