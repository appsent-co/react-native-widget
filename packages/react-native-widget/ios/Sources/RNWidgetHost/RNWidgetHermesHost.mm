// iOS adapters for the shared Hermes dispatcher.

#import "RNWidgetHermesHost.h"
#import "CoreTextMeasurer.h"
#import <os/log.h>

#include <jsi/jsi.h>

#include "rnwcore/AsyncPump.h"
#include "rnwcore/BundleBuffer.h"
#include "rnwcore/Dispatcher.h"
#include "rnwcore/Errors.h"
#include "rnwcore/PlatformHost.h"

#include <mach/mach.h>
#include <os/proc.h>

#include <memory>
#include <string>

namespace jsi = facebook::jsi;

@implementation RNWRenderResult
- (instancetype)initWithTreeJson:(NSString *)treeJson
                    darkTreeJson:(nullable NSString *)darkTreeJson
                      policyJson:(NSString *)policyJson
                              ok:(BOOL)ok
                    errorMessage:(nullable NSString *)errorMessage {
  if ((self = [super init])) {
    _treeJson = [treeJson copy];
    _darkTreeJson = [darkTreeJson copy];
    _policyJson = [policyJson copy];
    _ok = ok;
    _errorMessage = [errorMessage copy];
  }
  return self;
}

- (instancetype)initWithTreeJson:(NSString *)treeJson
                      policyJson:(NSString *)policyJson
                              ok:(BOOL)ok
                    errorMessage:(nullable NSString *)errorMessage {
  return [self initWithTreeJson:treeJson
                   darkTreeJson:nil
                     policyJson:policyJson
                             ok:ok
                   errorMessage:errorMessage];
}
@end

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

struct SemaphoreGate : rnwcore::ConcurrencyGate {
  void acquire() override {
    dispatch_semaphore_wait(rnwRuntimeSemaphore(), DISPATCH_TIME_FOREVER);
  }
  void release() override {
    dispatch_semaphore_signal(rnwRuntimeSemaphore());
  }
};

// --- memory instrumentation (DEBUG only) ------------------------------------
#if DEBUG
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
#else
void rnwLogMem(const char * /*phase*/) {}
#endif

// Platform log sink. In DEBUG builds, forwards all JS console.* messages to
// os_log + NSLog. In RELEASE builds, gates out console.log/info/warn and
// redacts error payloads (`%{private}s`, no NSLog) so user/WidgetStorage data
// never leaks to system logs.
struct OsLogLogger : rnwcore::Logger {
  void log(Level level, const std::string &message) override {
#if DEBUG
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
#else
    if (level == Level::Error) {
      os_log_error(RNWLog(), "[error] %{private}s", message.c_str());
    }
#endif
  }
  void mark(const char *phase) override { rnwLogMem(phase); }
};

// NSURLSession implementation of rnwcore::HttpClient.
struct UrlSessionHttp : rnwcore::HttpClient {
  NSURLSession *session = nil;  // per-boot ephemeral; invalidated on teardown

  void configure(const rnwcore::TransportTimeouts &t) {
    NSURLSessionConfiguration *cfg =
        [NSURLSessionConfiguration ephemeralSessionConfiguration];
    cfg.timeoutIntervalForRequest = t.requestTimeoutMs / 1000.0;
    cfg.timeoutIntervalForResource = t.resourceTimeoutMs / 1000.0;
    cfg.waitsForConnectivity = t.waitsForConnectivity ? YES : NO;
    session = [NSURLSession sessionWithConfiguration:cfg];
  }

  static std::string buildEnvelopeJson(NSData *data, NSURLResponse *response,
                                       NSError *error) {
    if (error != nil) {
      NSString *m = error.localizedDescription ?: @"network error";
      return FetchEnvelope::errorJson(
          std::string([m UTF8String] ?: "network error"));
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
          env.headers.emplace_back(
              std::string([lk UTF8String] ?: ""),
              std::string([(NSString *)v UTF8String] ?: ""));
        }
      }
    }
    return env.toJson();
  }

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
            mailbox->deliver(reqId, buildEnvelopeJson(d, resp, err));
          }];
    [task resume];
  }

  ~UrlSessionHttp() override { cancelAll(); }

  void cancelAll() override {
    if (session != nil) {
      [session invalidateAndCancel];
      session = nil;
    }
  }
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

RNWRenderResult *toRenderResult(const rnwcore::RenderResult &res) {
  return [[RNWRenderResult alloc]
      initWithTreeJson:toNS(res.treeJson)
          darkTreeJson:res.darkTreeJson.empty() ? nil : toNS(res.darkTreeJson)
            policyJson:toNS(res.policyJson)
                    ok:res.ok ? YES : NO
          errorMessage:res.error.empty() ? nil : toNS(res.error)];
}

// --- PlatformHost assembly --------------------------------------------------
// Tightened iOS Jetsam heap policy: 2 MB initial heap (avoids Hermes' 32 MB
// default reservation) and 16 MB max heap (fails with a catchable OOM well
// below the ~30 MB WidgetKit extension Jetsam cap).
constexpr uint32_t kInitHeapBytes = 2u << 20;        // 2 MB
constexpr uint32_t kRenderMaxHeapBytes = 16u << 20;  // 16 MB
constexpr uint32_t kLoadMaxHeapBytes = 16u << 20;    // 16 MB

rnwcore::PlatformHost makeHost(OsLogLogger *logger, UrlSessionHttp *http,
                               SemaphoreGate *gate,
                               rnwcore::TextMeasurer *textMeasurer,
                               uint32_t maxHeapBytes, int deadlineMs) {
  rnwcore::PlatformHost host;
  host.logger = logger;
  host.http = http;
  host.gate = gate;
  host.textMeasurer = textMeasurer;
  host.vm = rnwcore::VmConfig{kInitHeapBytes, maxHeapBytes,
                              /*bytecodeOnly=*/false};
  host.transport = rnwcore::TransportTimeouts::boundedBy(deadlineMs);
  if (http) http->configure(host.transport);
  return host;
}

}  // namespace

@implementation RNWidgetHermesHost

+ (NSString *)renderWithBundle:(NSString *)bundleSource
                         props:(NSString *)propsJson
                    widgetName:(NSString *)widgetName
                         width:(double)width
                        height:(double)height
                       storage:(NSString *)storageJson {
  static OsLogLogger logger;
  SemaphoreGate gate;
  rnwcore::PlatformHost host =
      makeHost(&logger, /*http=*/nullptr, &gate, &rnw::coreTextMeasurer(),
               kRenderMaxHeapBytes, /*deadlineMs=*/0);
  rnwcore::Dispatcher d(rnwcore::bufferFromBytes(toStd(bundleSource)), host);
  return toNS(d.render(
      toStd(propsJson),
      rnwcore::RenderOpts{width, height, toStd(widgetName), {}, 0.0},
      toStd(storageJson)));
}

+ (NSString *)renderWithBundlePath:(NSString *)bundlePath
                             props:(NSString *)propsJson
                        widgetName:(NSString *)widgetName
                             width:(double)width
                            height:(double)height
                           storage:(NSString *)storageJson {
  return [self renderWithPolicyAtBundlePath:bundlePath
                                      props:propsJson
                                 widgetName:widgetName
                                      width:width
                                     height:height
                                    storage:storageJson
                                colorScheme:nil
                                  fontScale:0.0]
      .treeJson;
}

+ (RNWRenderResult *)renderWithPolicyAtBundlePath:(NSString *)bundlePath
                                            props:(NSString *)propsJson
                                       widgetName:(NSString *)widgetName
                                            width:(double)width
                                           height:(double)height
                                          storage:(NSString *)storageJson
                                      colorScheme:(NSString *)colorScheme
                                        fontScale:(double)fontScale {
  return [self renderWithPolicyAtBundlePath:bundlePath
                                      props:propsJson
                                 widgetName:widgetName
                                      width:width
                                     height:height
                                    storage:storageJson
                                colorScheme:colorScheme
                                  fontScale:fontScale
                     renderBothColorSchemes:NO];
}

+ (RNWRenderResult *)renderWithPolicyAtBundlePath:(NSString *)bundlePath
                                            props:(NSString *)propsJson
                                       widgetName:(NSString *)widgetName
                                            width:(double)width
                                           height:(double)height
                                          storage:(NSString *)storageJson
                                      colorScheme:(NSString *)colorScheme
                                        fontScale:(double)fontScale
                           renderBothColorSchemes:(BOOL)renderBothColorSchemes {
  return [self renderWithPolicyAtBundlePath:bundlePath
                                      props:propsJson
                                 widgetName:widgetName
                                      width:width
                                     height:height
                                    storage:storageJson
                                colorScheme:colorScheme
                                  fontScale:fontScale
                     renderBothColorSchemes:renderBothColorSchemes
                                     family:nil
                                     config:nil];
}

+ (RNWRenderResult *)renderWithPolicyAtBundlePath:(NSString *)bundlePath
                                            props:(NSString *)propsJson
                                       widgetName:(NSString *)widgetName
                                            width:(double)width
                                           height:(double)height
                                          storage:(NSString *)storageJson
                                      colorScheme:(NSString *)colorScheme
                                        fontScale:(double)fontScale
                           renderBothColorSchemes:(BOOL)renderBothColorSchemes
                                           family:(nullable NSString *)family
                                           config:(nullable NSString *)configJson {
  std::shared_ptr<const jsi::Buffer> buffer =
      rnwcore::mmapFile(toStd(bundlePath));
  if (!buffer) {
    std::string err = "could not open bundle at " + toStd(bundlePath);
    return [[RNWRenderResult alloc]
        initWithTreeJson:toNS(rnwcore::errorCardJson(err))
              policyJson:@"{\"kind\":\"never\"}"
                      ok:NO
            errorMessage:toNS(err)];
  }
  static OsLogLogger logger;
  SemaphoreGate gate;
  rnwcore::PlatformHost host =
      makeHost(&logger, /*http=*/nullptr, &gate, &rnw::coreTextMeasurer(),
               kRenderMaxHeapBytes, /*deadlineMs=*/0);
  rnwcore::Dispatcher d(buffer, host);
  rnwcore::RenderOpts opts;
  opts.width = width;
  opts.height = height;
  opts.widgetName = toStd(widgetName);
  opts.colorScheme = toStd(colorScheme);
  opts.fontScale = fontScale;
  opts.renderBothColorSchemes = renderBothColorSchemes ? true : false;
  opts.family = toStd(family);
  opts.configJson = toStd(configJson);
  return toRenderResult(
      d.renderWithPolicy(toStd(propsJson), opts, toStd(storageJson)));
}

+ (NSString *)invokeActionWithBundle:(NSString *)bundleSource
                                name:(NSString *)name
                              params:(NSString *)paramsJson
                             storage:(NSString *)storageJson {
  const int deadline = rnwcore::kDefaultActionDeadlineMs;
  static OsLogLogger logger;
  UrlSessionHttp http;
  SemaphoreGate gate;
  rnwcore::PlatformHost host =
      makeHost(&logger, &http, &gate, /*textMeasurer=*/nullptr,
               kLoadMaxHeapBytes, deadline);
  rnwcore::Dispatcher d(rnwcore::bufferFromBytes(toStd(bundleSource)), host);
  return toNS(d.invokeAction(toStd(name), toStd(paramsJson), toStd(storageJson),
                             deadline));
}

+ (NSString *)invokeActionWithBundlePath:(NSString *)bundlePath
                                    name:(NSString *)name
                                  params:(NSString *)paramsJson
                                 storage:(NSString *)storageJson {
  return [self invokeActionWithBundlePath:bundlePath
                                     name:name
                                   params:paramsJson
                                  storage:storageJson
                               deadlineMs:rnwcore::kDefaultActionDeadlineMs];
}

+ (NSString *)invokeActionWithBundlePath:(NSString *)bundlePath
                                    name:(NSString *)name
                                  params:(NSString *)paramsJson
                                 storage:(NSString *)storageJson
                              deadlineMs:(int)deadlineMs {
  std::shared_ptr<const jsi::Buffer> buffer =
      rnwcore::mmapFile(toStd(bundlePath));
  if (!buffer) {
    return @"{\"ok\":false,\"error\":\"bundle file not found\"}";
  }
  const int deadline =
      deadlineMs > 0 ? deadlineMs : rnwcore::kDefaultActionDeadlineMs;
  static OsLogLogger logger;
  UrlSessionHttp http;
  SemaphoreGate gate;
  rnwcore::PlatformHost host =
      makeHost(&logger, &http, &gate, /*textMeasurer=*/nullptr,
               kLoadMaxHeapBytes, deadline);
  rnwcore::Dispatcher d(buffer, host);
  return toNS(d.invokeAction(toStd(name), toStd(paramsJson), toStd(storageJson),
                             deadline));
}

+ (NSString *)loadAndRenderWithBundlePath:(NSString *)bundlePath
                                    props:(NSString *)propsJson
                               widgetName:(NSString *)widgetName
                                    width:(double)width
                                   height:(double)height
                                  storage:(NSString *)storageJson
                                  context:(NSString *)ctxJson
                               deadlineMs:(int)deadlineMs {
  return [self loadAndRenderWithPolicyAtBundlePath:bundlePath
                                             props:propsJson
                                        widgetName:widgetName
                                             width:width
                                            height:height
                                           storage:storageJson
                                           context:ctxJson
                                       colorScheme:nil
                                         fontScale:0.0
                                        deadlineMs:deadlineMs]
      .treeJson;
}

+ (RNWRenderResult *)loadAndRenderWithPolicyAtBundlePath:(NSString *)bundlePath
                                                   props:(NSString *)propsJson
                                              widgetName:(NSString *)widgetName
                                                   width:(double)width
                                                  height:(double)height
                                                 storage:(NSString *)storageJson
                                                 context:(NSString *)ctxJson
                                             colorScheme:(NSString *)colorScheme
                                               fontScale:(double)fontScale
                                              deadlineMs:(int)deadlineMs {
  return [self loadAndRenderWithPolicyAtBundlePath:bundlePath
                                             props:propsJson
                                        widgetName:widgetName
                                             width:width
                                            height:height
                                           storage:storageJson
                                           context:ctxJson
                                       colorScheme:colorScheme
                                         fontScale:fontScale
                            renderBothColorSchemes:NO
                                        deadlineMs:deadlineMs];
}

+ (RNWRenderResult *)loadAndRenderWithPolicyAtBundlePath:(NSString *)bundlePath
                                                   props:(NSString *)propsJson
                                              widgetName:(NSString *)widgetName
                                                   width:(double)width
                                                  height:(double)height
                                                 storage:(NSString *)storageJson
                                                 context:(NSString *)ctxJson
                                             colorScheme:(NSString *)colorScheme
                                               fontScale:(double)fontScale
                                  renderBothColorSchemes:(BOOL)renderBothColorSchemes
                                              deadlineMs:(int)deadlineMs {
  return [self loadAndRenderWithPolicyAtBundlePath:bundlePath
                                             props:propsJson
                                        widgetName:widgetName
                                             width:width
                                            height:height
                                           storage:storageJson
                                           context:ctxJson
                                       colorScheme:colorScheme
                                         fontScale:fontScale
                            renderBothColorSchemes:renderBothColorSchemes
                                            family:nil
                                            config:nil
                                        deadlineMs:deadlineMs];
}

+ (RNWRenderResult *)loadAndRenderWithPolicyAtBundlePath:(NSString *)bundlePath
                                                   props:(NSString *)propsJson
                                              widgetName:(NSString *)widgetName
                                                   width:(double)width
                                                  height:(double)height
                                                 storage:(NSString *)storageJson
                                                 context:(NSString *)ctxJson
                                             colorScheme:(NSString *)colorScheme
                                               fontScale:(double)fontScale
                                  renderBothColorSchemes:(BOOL)renderBothColorSchemes
                                                  family:(nullable NSString *)family
                                                  config:(nullable NSString *)configJson
                                              deadlineMs:(int)deadlineMs {
  std::shared_ptr<const jsi::Buffer> buffer =
      rnwcore::mmapFile(toStd(bundlePath));
  if (!buffer) {
    std::string err = "could not open bundle at " + toStd(bundlePath);
    return [[RNWRenderResult alloc]
        initWithTreeJson:toNS(rnwcore::errorCardJson(err))
              policyJson:@"{\"kind\":\"never\"}"
                      ok:NO
            errorMessage:toNS(err)];
  }
  const int deadline = deadlineMs ? deadlineMs : rnwcore::kDefaultDeadlineMs;
  static OsLogLogger logger;
  UrlSessionHttp http;
  SemaphoreGate gate;
  rnwcore::PlatformHost host =
      makeHost(&logger, &http, &gate, &rnw::coreTextMeasurer(),
               kLoadMaxHeapBytes, deadline);
  rnwcore::Dispatcher d(buffer, host);
  rnwcore::RenderOpts opts;
  opts.width = width;
  opts.height = height;
  opts.widgetName = toStd(widgetName);
  opts.colorScheme = toStd(colorScheme);
  opts.fontScale = fontScale;
  opts.renderBothColorSchemes = renderBothColorSchemes ? true : false;
  opts.family = toStd(family);
  opts.configJson = toStd(configJson);
  return toRenderResult(d.loadAndRenderWithPolicy(
      toStd(propsJson), opts, toStd(storageJson), toStd(ctxJson), deadline));
}

+ (NSString *)readPolicyWithBundlePath:(NSString *)bundlePath
                            widgetName:(nullable NSString *)widgetName {
  std::shared_ptr<const jsi::Buffer> buffer =
      rnwcore::mmapFile(toStd(bundlePath));
  if (!buffer) {
    return @"{\"kind\":\"never\"}";
  }
  static OsLogLogger logger;
  SemaphoreGate gate;
  rnwcore::PlatformHost host =
      makeHost(&logger, /*http=*/nullptr, &gate, /*textMeasurer=*/nullptr,
               kRenderMaxHeapBytes, /*deadlineMs=*/0);
  rnwcore::Dispatcher d(buffer, host);
  return toNS(d.policy(toStd(widgetName)));
}

@end
