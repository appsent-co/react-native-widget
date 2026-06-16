// Objective-C facade over the one-shot Hermes widget host. Every call boots a
// fresh Hermes runtime, installs the host globals (console, scheduling,
// `__RNW_YOGA_LAYOUT`), evaluates `widget.bundle.js`, calls the registered JS
// entry, and discards the runtime. The contract is a plain `string -> string`,
// and the JS bundle references no host API. Swift talks to this via the
// bridging header.

#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@interface RNWidgetHermesHost : NSObject

/// Render a registered widget to its serialized `SerializedNode[]` JSON, with
/// Yoga frames attached for a widget cell of `width` x `height` points.
///
/// Mirrors `__RNW_WIDGET_RENDER(propsJson, optsJson, storageJson)`. Never
/// throws: a JS/native failure comes back as an on-widget error-card tree so the
/// caller always has something to draw.
+ (NSString *)renderWithBundle:(NSString *)bundleSource
                         props:(nullable NSString *)propsJson
                    widgetName:(nullable NSString *)widgetName
                         width:(double)width
                        height:(double)height
                       storage:(nullable NSString *)storageJson;

/// Like `renderWithBundle:` but takes a filesystem PATH to the bundle, which is
/// `mmap`'d (read-only, file-backed) rather than copied into memory. This is the
/// low-footprint path for a precompiled `.hbc`: Hermes reads bytecode in place
/// and pages it in on demand. Hermes auto-detects bytecode vs. source from the
/// buffer's magic header, so a `.js` path also works (on a non-lean VM).
+ (NSString *)renderWithBundlePath:(NSString *)bundlePath
                             props:(nullable NSString *)propsJson
                        widgetName:(nullable NSString *)widgetName
                             width:(double)width
                            height:(double)height
                           storage:(nullable NSString *)storageJson;

/// Invoke a named action (a tap). Mirrors `__RNW_ACTIONS.invoke(name, params,
/// storage)` and returns the `{ ok, result|error, state? }` envelope JSON. The
/// `state` field (if present) is the mutated WidgetStorage to persist.
+ (NSString *)invokeActionWithBundle:(NSString *)bundleSource
                                name:(NSString *)name
                              params:(nullable NSString *)paramsJson
                             storage:(nullable NSString *)storageJson;

/// Like `invokeActionWithBundle:` but `mmap`s the bundle from a filesystem PATH
/// (the low-footprint `.hbc` path; see `renderWithBundlePath:`).
+ (NSString *)invokeActionWithBundlePath:(NSString *)bundlePath
                                    name:(NSString *)name
                                  params:(nullable NSString *)paramsJson
                                 storage:(nullable NSString *)storageJson;

/// Data-driven render: run the widget's async `defineLoader` (which may
/// `await fetch(...)`, backed natively by NSURLSession + an async pump), then
/// render with the loaded data injected as the 4th `data` arg of
/// `__RNW_WIDGET_RENDER`. Blocks the calling thread up to `deadlineMs` while the
/// pump waits on the network, so call this off the main thread (a background
/// queue / the extension's getTimeline work queue). On timeout/failure it
/// renders the widget's placeholder. `context` is the loader ctx JSON
/// (`{ storage, width, height, widget, config }`).
+ (NSString *)loadAndRenderWithBundlePath:(NSString *)bundlePath
                                    props:(nullable NSString *)propsJson
                               widgetName:(nullable NSString *)widgetName
                                    width:(double)width
                                   height:(double)height
                                  storage:(nullable NSString *)storageJson
                                  context:(nullable NSString *)ctxJson
                               deadlineMs:(int)deadlineMs;

/// Read a widget's declarative refresh policy. Mirrors
/// `__RNW_WIDGET_POLICY(widgetName)` and returns a `RefreshPolicy` JSON string
/// (`{"kind":"never"}` | `{"kind":"after","inMs":N}` |
/// `{"kind":"periodic","everyMs":N}` | `{"kind":"atDates","dates":[...]}`). Boots
/// a one-shot Hermes (no network), so it is cheap but should still run off the
/// main thread when possible. Never throws: on any failure it returns
/// `{"kind":"never"}` so the timeline provider just doesn't schedule a refresh.
+ (NSString *)readPolicyWithBundlePath:(NSString *)bundlePath
                            widgetName:(nullable NSString *)widgetName;

@end

NS_ASSUME_NONNULL_END
