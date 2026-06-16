// One-shot Hermes host for the headless widget runtime. Every render/action
// boots a fresh Hermes runtime, installs host globals (console, scheduling,
// Yoga), evaluates the JS bundle, calls the registered entry, drains, and
// discards the runtime. There are no TurboModules / UIManager / event bridge: a
// widget has no live JS at display time, so the tree is serialized to JSON and
// returned directly (string in, string out). The JS contract
// (`__RNW_WIDGET_RENDER`, `__RNW_ACTIONS.invoke`, `__RNW_YOGA_LAYOUT`) is
// platform-independent, so the same widget.bundle.js runs on iOS and Android.

#import "RNWidgetHermesHost.h"
#import <os/log.h>

#include <hermes/hermes.h>
#include <jsi/jsi.h>

// The shared, platform-neutral C++ core (native/host-core) provides the Yoga
// layout host fn, the JSON/error-card helpers, the console + scheduling
// installers, and the bundle-buffer factories. Console routes through an injected
// Logger seam (OsLogLogger below) so os_log/NSLog is not hard-coded in the
// installer. <yoga/Yoga.h> and the POSIX mmap headers are pulled in transitively
// via rnwcore.
#include "rnwcore/BundleBuffer.h"
#include "rnwcore/Errors.h"
#include "rnwcore/HostGlobals.h"
#include "rnwcore/AsyncPump.h"     // Mailbox / LoadState / pumpLoad / settlePass
#include "rnwcore/Dispatcher.h"    // Dispatcher / RenderOpts / kDefaultDeadlineMs
#include "rnwcore/PlatformHost.h"  // HttpClient / FetchEnvelope / TransportTimeouts
#include "rnwcore/Runtime.h"
#include "rnwcore/Yoga.h"

#include <mach/mach.h>
#include <os/proc.h>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

namespace jsi = facebook::jsi;

static os_log_t RNWLog() {
  static os_log_t log = os_log_create("com.appsent.widget", "hermes");
  return log;
}

namespace {

using rnwcore::FetchEnvelope;
using rnwcore::Mailbox;

constexpr int kBodyCapBytes = 256 * 1024;  // 256KB response cap (jetsam budget)

// Cap live Hermes runtimes at 1 per process: a placed widget runs in the
// ~30MB-capped extension, so two concurrent boots could blow the cap.
dispatch_semaphore_t rnwRuntimeSemaphore() {
  static dispatch_semaphore_t sem;
  static dispatch_once_t once;
  dispatch_once(&once, ^{ sem = dispatch_semaphore_create(1); });
  return sem;
}

// ConcurrencyGate impl backing the process-wide runtime cap (cap=1). The
// Dispatcher acquires it around every boot and holds it for the whole method body,
// covering both the boot and the RuntimeCradle teardown (which still needs the
// live runtime), so the runtime is always destroyed before the gate is released.
struct SemaphoreGate : rnwcore::ConcurrencyGate {
  void acquire() override {
    dispatch_semaphore_wait(rnwRuntimeSemaphore(), DISPATCH_TIME_FOREVER);
  }
  void release() override {
    dispatch_semaphore_signal(rnwRuntimeSemaphore());
  }
};

// --- memory instrumentation -------------------------------------------------
// jetsam enforces the widget-extension memory limit on PEAK phys_footprint, so
// that is the number we log. os_proc_available_memory() reports bytes-until-
// limit (0 if over) and is only meaningful on a real device. Logged around the
// Hermes boot to expose the parse/compile memory transient.
double rnwPhysFootprintMB() {
  task_vm_info_data_t info;
  mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
  if (task_info(mach_task_self(), TASK_VM_INFO,
                reinterpret_cast<task_info_t>(&info), &count) != KERN_SUCCESS) {
    return -1.0;
  }
  return static_cast<double>(info.phys_footprint) / (1024.0 * 1024.0);
}

void rnwLogMem(const char *phase) {
  const double foot = rnwPhysFootprintMB();
  const size_t avail = os_proc_available_memory();  // 0 on simulator/over-limit
  os_log_info(RNWLog(), "[mem] %{public}s phys_footprint=%.1fMB avail=%.1fMB",
              phase, foot,
              avail ? static_cast<double>(avail) / (1024.0 * 1024.0) : -1.0);
  NSLog(@"[RNWidget:mem] %s phys_footprint=%.1fMB avail=%.1fMB", phase, foot,
        avail ? static_cast<double>(avail) / (1024.0 * 1024.0) : -1.0);
}

// Platform sink the shared console installer routes through: os_log_with_type to
// the "com.appsent.widget"/"hermes" subsystem plus an NSLog so console output is
// also visible in the Xcode debug console. mark() forwards to the rnwLogMem probe.
struct OsLogLogger : rnwcore::Logger {
  void log(Level level, const std::string &message) override {
    const char *lvl = "log";
    os_log_type_t type = OS_LOG_TYPE_INFO;
    switch (level) {
      case Level::Log:
        lvl = "log";
        type = OS_LOG_TYPE_INFO;
        break;
      case Level::Info:
        lvl = "info";
        type = OS_LOG_TYPE_INFO;
        break;
      case Level::Warn:
        lvl = "warn";
        type = OS_LOG_TYPE_DEFAULT;
        break;
      case Level::Error:
        lvl = "error";
        type = OS_LOG_TYPE_ERROR;
        break;
    }
    os_log_with_type(RNWLog(), type, "[%{public}s] %{public}s", lvl,
                     message.c_str());
    NSLog(@"[RNWidget:%s] %s", lvl, message.c_str());
  }
  void mark(const char *phase) override { rnwLogMem(phase); }
};

// NSURLSession implementation of the rnwcore::HttpClient transport that the
// shared installFetch (HostGlobals.cpp) drives. start()/cancelAll() are
// owner-thread-only per the HttpClient contract (start runs inside the
// __RNW_FETCH host fn; cancelAll runs in ~RuntimeCradle, both on the owner
// thread), so the completion block captures ONLY the shared_ptr<Mailbox> + reqId,
// never jsi / LoadState. The completion runs on an arbitrary session queue,
// builds a rnwcore::FetchEnvelope, and pushes env.toJson() via Mailbox::deliver,
// which is dropped if the mailbox is no longer alive (the late-completion /
// teardown race is handled in the shared mailbox, not here).
struct UrlSessionHttp : rnwcore::HttpClient {
  NSURLSession *session = nil;  // per-boot ephemeral; invalidated on teardown

  // Configure the per-boot ephemeral session from the bounded TransportTimeouts.
  // Called by the owner thread before boot.
  void configure(const rnwcore::TransportTimeouts &t) {
    NSURLSessionConfiguration *cfg =
        [NSURLSessionConfiguration ephemeralSessionConfiguration];
    cfg.timeoutIntervalForRequest = t.requestTimeoutMs / 1000.0;
    cfg.timeoutIntervalForResource = t.resourceTimeoutMs / 1000.0;
    cfg.waitsForConnectivity = t.waitsForConnectivity ? YES : NO;
    session = [NSURLSession sessionWithConfiguration:cfg];
  }

  // Build the FetchEnvelope from a URLSession completion. Runs off the owner
  // thread (the session queue): pure ObjC/POD, no JSI. Serialized via toJson().
  static std::string buildEnvelopeJson(NSData *data, NSURLResponse *response,
                                       NSError *error) {
    if (error != nil) {
      NSString *m = error.localizedDescription ?: @"network error";
      return FetchEnvelope::errorJson(std::string([m UTF8String] ?: "network error"));
    }
    if (data.length > (NSUInteger)kBodyCapBytes) {
      return FetchEnvelope::errorJson("response too large");
    }
    NSHTTPURLResponse *http = [response isKindOfClass:[NSHTTPURLResponse class]]
                                  ? (NSHTTPURLResponse *)response
                                  : nil;
    long status = http ? (long)http.statusCode : 200;
    NSString *ct = http ? http.allHeaderFields[@"Content-Type"] : nil;
    if ([ct isKindOfClass:[NSString class]]) {
      NSString *lc = [ct lowercaseString];
      if ([lc rangeOfString:@"json"].location == NSNotFound &&
          [lc rangeOfString:@"text"].location == NSNotFound) {
        return FetchEnvelope::errorJson("non-text response");
      }
    }
    NSString *bodyStr =
        data ? ([[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]
                    ?: @"")
             : @"";
    FetchEnvelope env;
    env.ok = true;
    env.status = (int)status;
    env.body = std::string([bodyStr UTF8String] ?: "");
    if (http) {
      for (id k in http.allHeaderFields) {
        id v = http.allHeaderFields[k];
        if ([k isKindOfClass:[NSString class]] &&
            [v isKindOfClass:[NSString class]]) {
          NSString *lk = [(NSString *)k lowercaseString];
          env.headers.emplace_back(std::string([lk UTF8String] ?: ""),
                                   std::string([(NSString *)v UTF8String] ?: ""));
        }
      }
    }
    return env.toJson();
  }

  // Owner thread. Fire-and-forget URLSession kick; the completion block captures
  // only the shared_ptr<Mailbox> + reqId. The param is `reqId`, not `id`, because
  // `id` is an Objective-C keyword.
  void start(uint64_t reqId, const std::string &url, const std::string &optsJson,
             std::shared_ptr<Mailbox> mailbox) override {
    NSString *urlStr = [[NSString alloc] initWithBytes:url.data()
                                                length:url.size()
                                              encoding:NSUTF8StringEncoding]
                           ?: @"";
    NSString *nsOpts = [[NSString alloc] initWithBytes:optsJson.data()
                                                length:optsJson.size()
                                              encoding:NSUTF8StringEncoding]
                           ?: @"{}";
    NSURL *nsUrl = [NSURL URLWithString:urlStr];
    if (nsUrl == nil) {
      mailbox->deliver(reqId, FetchEnvelope::errorJson("bad url"));
      return;
    }
    NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:nsUrl];
    NSData *optsData = [nsOpts dataUsingEncoding:NSUTF8StringEncoding];
    id opts = optsData ? [NSJSONSerialization JSONObjectWithData:optsData
                                                         options:0
                                                           error:nil]
                       : nil;
    if ([opts isKindOfClass:[NSDictionary class]]) {
      NSDictionary *o = (NSDictionary *)opts;
      id method = o[@"method"];
      if ([method isKindOfClass:[NSString class]]) req.HTTPMethod = method;
      id headers = o[@"headers"];
      if ([headers isKindOfClass:[NSDictionary class]]) {
        for (id k in (NSDictionary *)headers) {
          id v = ((NSDictionary *)headers)[k];
          if ([k isKindOfClass:[NSString class]] &&
              [v isKindOfClass:[NSString class]])
            [req setValue:v forHTTPHeaderField:k];
        }
      }
      id body = o[@"body"];
      if ([body isKindOfClass:[NSString class]] &&
          ![req.HTTPMethod isEqualToString:@"GET"] &&
          ![req.HTTPMethod isEqualToString:@"HEAD"]) {
        req.HTTPBody = [(NSString *)body dataUsingEncoding:NSUTF8StringEncoding];
      }
    }
    if (session == nil) {
      mailbox->deliver(reqId, FetchEnvelope::errorJson("no session"));
      return;
    }
    NSURLSessionDataTask *task = [session
        dataTaskWithRequest:req
          completionHandler:^(NSData *d, NSURLResponse *resp, NSError *err) {
            // Captures only `mailbox` (shared_ptr, outlives the runtime) +
            // reqId — never JSI / LoadState. Dropped if the mailbox is dead.
            mailbox->deliver(reqId, buildEnvelopeJson(d, resp, err));
          }];
    [task resume];
  }

  // Owner thread (RAII teardown via ~RuntimeCradle). Late completions after this
  // are harmless no-ops (the mailbox is already !alive).
  void cancelAll() override { [session invalidateAndCancel]; }
};

std::string toStd(NSString *s) {
  if (s == nil) return {};
  return std::string([s UTF8String] ?: "");
}

NSString *toNS(const std::string &s) {
  return [[NSString alloc] initWithBytes:s.data()
                                  length:s.size()
                                encoding:NSUTF8StringEncoding]
             ?: @"";
}

// --- PlatformHost assembly --------------------------------------------------
// The ObjC bridges below build a PlatformHost (the iOS seams + the per-entry
// VmConfig / TransportTimeouts) and call rnwcore::Dispatcher. makeHost
// centralizes the iOS heap policy and the gate so each bridge stays a few lines.
//
// VmConfig: the synchronous render/invoke paths use initHeap 2MB / max 64MB; the
// load path uses initHeap 2MB / max 24MB. bytecodeOnly is false (full simulator
// VM — see project.yml).
rnwcore::PlatformHost makeHost(OsLogLogger *logger, UrlSessionHttp *http,
                               SemaphoreGate *gate, uint32_t maxHeapBytes,
                               int deadlineMs) {
  rnwcore::PlatformHost host;
  host.logger = logger;
  host.http = http;       // nullptr on render/invoke; set on load
  host.gate = gate;       // process-wide cap=1; wraps all boots
  host.vm = rnwcore::VmConfig{2u << 20, maxHeapBytes, /*bytecodeOnly=*/false};
  // Bounded transport timeouts derived from the pump deadline (resource < dl).
  // The default 8000ms deadline yields request=6 / resource=7 / connect=5 /
  // waitsForConnectivity=NO. Ignored on render/invoke (no http).
  host.transport = rnwcore::TransportTimeouts::boundedBy(deadlineMs);
  if (http) http->configure(host.transport);
  return host;
}

}  // namespace

@implementation RNWidgetHermesHost

// Synchronous render/invoke heap: initHeap 2MB / max 64MB. Load heap: initHeap
// 2MB / max 24MB.
static const uint32_t kRenderMaxHeapBytes = 64u << 20;
static const uint32_t kLoadMaxHeapBytes = 24u << 20;

+ (NSString *)renderWithBundle:(NSString *)bundleSource
                         props:(NSString *)propsJson
                    widgetName:(NSString *)widgetName
                         width:(double)width
                        height:(double)height
                       storage:(NSString *)storageJson {
  static OsLogLogger logger;  // process-lifetime sink; stateless, reused
  SemaphoreGate gate;
  rnwcore::PlatformHost host =
      makeHost(&logger, /*http=*/nullptr, &gate, kRenderMaxHeapBytes,
               /*deadlineMs=*/0);
  rnwcore::Dispatcher d(rnwcore::bufferFromBytes(toStd(bundleSource)), host);
  return toNS(d.render(toStd(propsJson),
                       rnwcore::RenderOpts{width, height, toStd(widgetName)},
                       toStd(storageJson)));
}

+ (NSString *)renderWithBundlePath:(NSString *)bundlePath
                             props:(NSString *)propsJson
                        widgetName:(NSString *)widgetName
                             width:(double)width
                            height:(double)height
                           storage:(NSString *)storageJson {
  std::shared_ptr<const jsi::Buffer> buffer =
      rnwcore::mmapFile(toStd(bundlePath));
  if (!buffer) {
    return toNS(rnwcore::errorCardJson("could not open bundle at " + toStd(bundlePath)));
  }
  static OsLogLogger logger;  // process-lifetime sink; stateless, reused
  SemaphoreGate gate;
  rnwcore::PlatformHost host =
      makeHost(&logger, /*http=*/nullptr, &gate, kRenderMaxHeapBytes,
               /*deadlineMs=*/0);
  rnwcore::Dispatcher d(buffer, host);
  return toNS(d.render(toStd(propsJson),
                       rnwcore::RenderOpts{width, height, toStd(widgetName)},
                       toStd(storageJson)));
}

+ (NSString *)invokeActionWithBundle:(NSString *)bundleSource
                                name:(NSString *)name
                              params:(NSString *)paramsJson
                             storage:(NSString *)storageJson {
  static OsLogLogger logger;  // process-lifetime sink; stateless, reused
  SemaphoreGate gate;
  rnwcore::PlatformHost host =
      makeHost(&logger, /*http=*/nullptr, &gate, kRenderMaxHeapBytes,
               /*deadlineMs=*/0);
  rnwcore::Dispatcher d(rnwcore::bufferFromBytes(toStd(bundleSource)), host);
  return toNS(
      d.invokeAction(toStd(name), toStd(paramsJson), toStd(storageJson)));
}

+ (NSString *)invokeActionWithBundlePath:(NSString *)bundlePath
                                    name:(NSString *)name
                                  params:(NSString *)paramsJson
                                 storage:(NSString *)storageJson {
  std::shared_ptr<const jsi::Buffer> buffer =
      rnwcore::mmapFile(toStd(bundlePath));
  if (!buffer) {
    return @"{\"ok\":false,\"error\":\"bundle file not found\"}";
  }
  static OsLogLogger logger;  // process-lifetime sink; stateless, reused
  SemaphoreGate gate;
  rnwcore::PlatformHost host =
      makeHost(&logger, /*http=*/nullptr, &gate, kRenderMaxHeapBytes,
               /*deadlineMs=*/0);
  rnwcore::Dispatcher d(buffer, host);
  return toNS(
      d.invokeAction(toStd(name), toStd(paramsJson), toStd(storageJson)));
}

+ (NSString *)loadAndRenderWithBundlePath:(NSString *)bundlePath
                                    props:(NSString *)propsJson
                               widgetName:(NSString *)widgetName
                                    width:(double)width
                                   height:(double)height
                                  storage:(NSString *)storageJson
                                  context:(NSString *)ctxJson
                               deadlineMs:(int)deadlineMs {
  std::shared_ptr<const jsi::Buffer> buffer =
      rnwcore::mmapFile(toStd(bundlePath));
  if (!buffer) {
    return toNS(rnwcore::errorCardJson("could not open bundle at " + toStd(bundlePath)));
  }
  // C++ fallback only; the Swift caller's default (8000) governs what is actually
  // passed here.
  const int deadline = deadlineMs ? deadlineMs : rnwcore::kDefaultDeadlineMs;
  static OsLogLogger logger;  // process-lifetime sink; stateless, reused
  UrlSessionHttp http;
  SemaphoreGate gate;
  rnwcore::PlatformHost host =
      makeHost(&logger, &http, &gate, kLoadMaxHeapBytes, deadline);
  rnwcore::Dispatcher d(buffer, host);
  return toNS(d.loadAndRender(
      toStd(propsJson), rnwcore::RenderOpts{width, height, toStd(widgetName)},
      toStd(storageJson), toStd(ctxJson), deadline));
}

// Declarative refresh-policy read. Boots a render-style Hermes (no http / no load
// state) and calls rnwcore::Dispatcher::policy, which invokes
// __RNW_WIDGET_POLICY(widgetName) and returns the RefreshPolicy JSON (or
// {"kind":"never"} on any failure). Reuses the render heap policy and the
// process-wide SemaphoreGate; this path never fetches, so it has no deadline or
// transport. RefreshPolicy+Timeline.swift decodes the result.
+ (NSString *)readPolicyWithBundlePath:(NSString *)bundlePath
                            widgetName:(nullable NSString *)widgetName {
  std::shared_ptr<const jsi::Buffer> buffer =
      rnwcore::mmapFile(toStd(bundlePath));
  if (!buffer) {
    // No bundle => no policy we can read => the conservative "never" default, so
    // the provider simply doesn't schedule a refresh (mirrors the core default).
    return @"{\"kind\":\"never\"}";
  }
  static OsLogLogger logger;  // process-lifetime sink; stateless, reused
  SemaphoreGate gate;
  rnwcore::PlatformHost host =
      makeHost(&logger, /*http=*/nullptr, &gate, kRenderMaxHeapBytes,
               /*deadlineMs=*/0);
  rnwcore::Dispatcher d(buffer, host);
  return toNS(d.policy(toStd(widgetName)));
}

@end
