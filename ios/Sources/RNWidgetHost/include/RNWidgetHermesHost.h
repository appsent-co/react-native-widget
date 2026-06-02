// Objective-C facade over the one-shot Hermes widget host (impl in
// RNWidgetHermesHost.mm). This is the iOS sibling of the Android JNI
// `HermesWidgetHost` (android/src/main/cpp/HermesWidgetHost.cpp): every call
// boots a fresh Hermes runtime, installs the host globals (console, scheduling,
// `__RNW_YOGA_LAYOUT`), evaluates the SAME `widget.bundle.js`, calls the
// registered JS entry, and discards the runtime.
//
// The contract is identical across platforms: plain `string -> string`. The JS
// bundle references no host API, so the exact bytes that run under Android
// Hermes run here unchanged. Swift talks to this via the bridging header.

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

/// Invoke a named action (a tap). Mirrors `__RNW_ACTIONS.invoke(name, params,
/// storage)` and returns the `{ ok, result|error, state? }` envelope JSON. The
/// `state` field (if present) is the mutated WidgetStorage to persist.
+ (NSString *)invokeActionWithBundle:(NSString *)bundleSource
                                name:(NSString *)name
                              params:(nullable NSString *)paramsJson
                             storage:(nullable NSString *)storageJson;

@end

NS_ASSUME_NONNULL_END
