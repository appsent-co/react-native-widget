// Objective-C facade over the one-shot Hermes widget host. Every call boots a
// fresh Hermes runtime, installs the host globals (console, scheduling,
// `host.layout` with CoreText text measurement), evaluates the widget
// bundle, calls the registered JS entry, and discards the runtime. The contract
// is a plain `string -> string`, and the JS bundle references no host API.
// Swift talks to this via the bridging header.

#import <Foundation/Foundation.h>

#import <CoreGraphics/CoreGraphics.h>

NS_ASSUME_NONNULL_BEGIN

#if TARGET_OS_IPHONE
/// UTF-16 ranges and pixel-aligned image sizes, shared by layout and drawing.
FOUNDATION_EXPORT void RNWEnumerateInlineEmoji(
    NSString *text, CGFloat size,
    void (^visit)(NSRange range, CGSize bounds, CGFloat scale));
#endif

/// Structured result from a single-boot render (+ policy read), eliminating the
/// second Hermes boot previously required to read `runtime.getPolicy` and
/// surfacing structured error status for last-known-good (LKG) fallback + error
/// hooks in production.
@interface RNWRenderResult : NSObject
@property(nonatomic, copy, readonly) NSString *treeJson;
@property(nonatomic, copy, readonly, nullable) NSString *darkTreeJson;
@property(nonatomic, copy, readonly) NSString *policyJson;
@property(nonatomic, assign, readonly) BOOL ok;
@property(nonatomic, copy, readonly, nullable) NSString *errorMessage;
- (instancetype)initWithTreeJson:(NSString *)treeJson
                    darkTreeJson:(nullable NSString *)darkTreeJson
                      policyJson:(NSString *)policyJson
                              ok:(BOOL)ok
                    errorMessage:(nullable NSString *)errorMessage;
- (instancetype)initWithTreeJson:(NSString *)treeJson
                      policyJson:(NSString *)policyJson
                              ok:(BOOL)ok
                    errorMessage:(nullable NSString *)errorMessage;
@end

@interface RNWidgetHermesHost : NSObject

/// Render a registered widget to its serialized `SerializedNode[]` JSON, with
/// Yoga frames attached for a widget cell of `width` x `height` points.
+ (NSString *)renderWithBundle:(NSString *)bundleSource
                         props:(nullable NSString *)propsJson
                    widgetName:(nullable NSString *)widgetName
                         width:(double)width
                        height:(double)height
                       storage:(nullable NSString *)storageJson;

/// Like `renderWithBundle:` but `mmap`s the bundle from a filesystem PATH (the
/// low-footprint `.hbc` path).
+ (NSString *)renderWithBundlePath:(NSString *)bundlePath
                             props:(nullable NSString *)propsJson
                        widgetName:(nullable NSString *)widgetName
                             width:(double)width
                            height:(double)height
                           storage:(nullable NSString *)storageJson;

/// Single-boot render + refresh-policy read at `bundlePath`, threading
/// `colorScheme` ("light"|"dark") and `fontScale` (Dynamic Type factor) into
/// both JS render context and native CoreText measurement.
+ (RNWRenderResult *)renderWithPolicyAtBundlePath:(NSString *)bundlePath
                                            props:(nullable NSString *)propsJson
                                       widgetName:(nullable NSString *)widgetName
                                            width:(double)width
                                           height:(double)height
                                          storage:(nullable NSString *)storageJson
                                      colorScheme:(nullable NSString *)colorScheme
                                        fontScale:(double)fontScale;

/// Like `renderWithPolicyAtBundlePath:...` with optional dual-appearance
/// (`renderBothColorSchemes = YES`) rendering BOTH `"light"` (`treeJson`) and
/// `"dark"` (`darkTreeJson`) inside the SAME single Hermes boot so WidgetKit
/// can archive both Light and Dark variants natively.
+ (RNWRenderResult *)renderWithPolicyAtBundlePath:(NSString *)bundlePath
                                            props:(nullable NSString *)propsJson
                                       widgetName:(nullable NSString *)widgetName
                                            width:(double)width
                                           height:(double)height
                                          storage:(nullable NSString *)storageJson
                                      colorScheme:(nullable NSString *)colorScheme
                                        fontScale:(double)fontScale
                           renderBothColorSchemes:(BOOL)renderBothColorSchemes;

/// Full single-boot render + policy read threading `family` (`"systemSmall"`,
/// `"systemMedium"`, ...) and per-instance widget `config` JSON (`"{...}"`)
/// into JS render context + component props.
+ (RNWRenderResult *)renderWithPolicyAtBundlePath:(NSString *)bundlePath
                                            props:(nullable NSString *)propsJson
                                       widgetName:(nullable NSString *)widgetName
                                            width:(double)width
                                           height:(double)height
                                          storage:(nullable NSString *)storageJson
                                      colorScheme:(nullable NSString *)colorScheme
                                        fontScale:(double)fontScale
                           renderBothColorSchemes:(BOOL)renderBothColorSchemes
                                           family:(nullable NSString *)family
                                           config:(nullable NSString *)configJson;

/// Invoke a named action (a tap). Supports both synchronous handlers and async
/// handlers (which may `await fetch(...)` via the native async pump).
+ (NSString *)invokeActionWithBundle:(NSString *)bundleSource
                                name:(NSString *)name
                              params:(nullable NSString *)paramsJson
                             storage:(nullable NSString *)storageJson;

/// Like `invokeActionWithBundle:` but `mmap`s the bundle from a filesystem PATH
/// and runs with the default async action deadline (8000ms).
+ (NSString *)invokeActionWithBundlePath:(NSString *)bundlePath
                                    name:(NSString *)name
                                  params:(nullable NSString *)paramsJson
                                 storage:(nullable NSString *)storageJson;

/// Like `invokeActionWithBundlePath:name:params:storage:` with an explicit
/// `deadlineMs` for async actions that `await fetch(...)`.
+ (NSString *)invokeActionWithBundlePath:(NSString *)bundlePath
                                    name:(NSString *)name
                                  params:(nullable NSString *)paramsJson
                                 storage:(nullable NSString *)storageJson
                              deadlineMs:(int)deadlineMs;

/// Data-driven render: run the widget's async `defineLoader` (which may
/// `await fetch(...)`, backed natively by NSURLSession + an async pump), then
/// render with the loaded data injected as the 4th `data` arg of
/// `runtime.render`.
+ (NSString *)loadAndRenderWithBundlePath:(NSString *)bundlePath
                                    props:(nullable NSString *)propsJson
                               widgetName:(nullable NSString *)widgetName
                                    width:(double)width
                                   height:(double)height
                                  storage:(nullable NSString *)storageJson
                                  context:(nullable NSString *)ctxJson
                               deadlineMs:(int)deadlineMs;

/// Single-boot load + render + refresh-policy read at `bundlePath`, threading
/// `colorScheme` and `fontScale` into layout and render context.
+ (RNWRenderResult *)loadAndRenderWithPolicyAtBundlePath:(NSString *)bundlePath
                                                   props:(nullable NSString *)propsJson
                                              widgetName:(nullable NSString *)widgetName
                                                   width:(double)width
                                                  height:(double)height
                                                 storage:(nullable NSString *)storageJson
                                                 context:(nullable NSString *)ctxJson
                                             colorScheme:(nullable NSString *)colorScheme
                                               fontScale:(double)fontScale
                                              deadlineMs:(int)deadlineMs;

/// Like `loadAndRenderWithPolicyAtBundlePath:...` with optional dual-appearance
/// (`renderBothColorSchemes = YES`): runs the loader ONCE, then renders both
/// `"light"` and `"dark"` with the loaded data inside the SAME Hermes boot.
+ (RNWRenderResult *)loadAndRenderWithPolicyAtBundlePath:(NSString *)bundlePath
                                                   props:(nullable NSString *)propsJson
                                              widgetName:(nullable NSString *)widgetName
                                                   width:(double)width
                                                  height:(double)height
                                                 storage:(nullable NSString *)storageJson
                                                 context:(nullable NSString *)ctxJson
                                             colorScheme:(nullable NSString *)colorScheme
                                               fontScale:(double)fontScale
                                  renderBothColorSchemes:(BOOL)renderBothColorSchemes
                                              deadlineMs:(int)deadlineMs;

/// Full single-boot load + render + policy read threading `family` and
/// per-instance widget `config` JSON into both loader context and render pass.
+ (RNWRenderResult *)loadAndRenderWithPolicyAtBundlePath:(NSString *)bundlePath
                                                   props:(nullable NSString *)propsJson
                                              widgetName:(nullable NSString *)widgetName
                                                   width:(double)width
                                                  height:(double)height
                                                 storage:(nullable NSString *)storageJson
                                                 context:(nullable NSString *)ctxJson
                                             colorScheme:(nullable NSString *)colorScheme
                                               fontScale:(double)fontScale
                                  renderBothColorSchemes:(BOOL)renderBothColorSchemes
                                                  family:(nullable NSString *)family
                                                  config:(nullable NSString *)configJson
                                              deadlineMs:(int)deadlineMs;

/// Read a widget's declarative refresh policy. Prefer the single-boot
/// `*WithPolicyAtBundlePath:` entries above when rendering to avoid double-boot.
+ (NSString *)readPolicyWithBundlePath:(NSString *)bundlePath
                            widgetName:(nullable NSString *)widgetName;

@end

NS_ASSUME_NONNULL_END
