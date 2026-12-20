// TurboModule registration for the Swift `ReactWidgetCenterModule`
// (@objc(ReactWidgetCenter)): declares the module and method exports so the Swift
// class is discovered and its selectors are callable from JS.
//
// Guarded on `#if __has_include(<React/RCTBridgeModule.h>)`. React's headers exist
// only in a real RN app target, so without React on the path this file compiles to
// nothing. The companion ReactWidgetCenterModule.swift is
// `#if canImport(React)`-guarded the same way, so the pair is emitted only when
// React is present.

#if __has_include(<React/RCTBridgeModule.h>)

#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>

// Bind the JS module name "ReactWidgetCenter" to the Swift class
// ReactWidgetCenterModule.
@interface RCT_EXTERN_REMAP_MODULE(ReactWidgetCenter, ReactWidgetCenterModule, NSObject)

RCT_EXTERN_METHOD(setWidgetState : (NSString *)widgetId stateJson : (NSString *)stateJson)
RCT_EXTERN_METHOD(mergeWidgetState : (NSString *)widgetId patchJson : (NSString *)patchJson)
RCT_EXTERN_METHOD(mergeWidgetStateAsync : (NSString *)widgetId patchJson : (NSString *)patchJson
                  resolve : (RCTPromiseResolveBlock)resolve reject : (RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(compareAndRemoveWidgetState : (NSString *)key expectedJson : (NSString *)expectedJson
                  resolve : (RCTPromiseResolveBlock)resolve reject : (RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(saveWidgetAsset : (NSString *)name sourceUri : (NSString *)sourceUri
                  resolve : (RCTPromiseResolveBlock)resolve reject : (RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(getWidgetAsset : (NSString *)name resolve : (RCTPromiseResolveBlock)resolve
                  reject : (RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(removeWidgetAsset : (NSString *)name resolve : (RCTPromiseResolveBlock)resolve
                  reject : (RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(reloadWidget : (NSString *)widgetId)
RCT_EXTERN_METHOD(stageDevBundle : (NSString *)widgetId bundleJs : (NSString *)bundleJs)
RCT_EXTERN_METHOD(stageDevBundleBytecode : (NSString *)widgetId bytecodeBase64 : (NSString *)bytecodeBase64)

// Synchronous read: returns the persisted state JSON string to the JS caller.
RCT_EXTERN__BLOCKING_SYNCHRONOUS_METHOD(getWidgetState
                                        : (NSString *)widgetId)

@end

// Keep the React emitter in the app-only pod. Darwin notifications are delivered
// on the main run loop, even when the writer was a WidgetKit AppIntent.
@interface RNWidgetStorageEvents : RCTEventEmitter
@end

static void storageChanged(CFNotificationCenterRef center, void *observer,
                           CFNotificationName name, const void *object, CFDictionaryRef info) {
  RNWidgetStorageEvents *events = (__bridge RNWidgetStorageEvents *)observer;
  [events sendEventWithName:@"RNWidgetStorageChanged" body:nil];
}

@implementation RNWidgetStorageEvents

RCT_EXPORT_MODULE(RNWidgetStorageEvents)

+ (BOOL)requiresMainQueueSetup { return NO; }
- (dispatch_queue_t)methodQueue { return dispatch_get_main_queue(); }
- (NSArray<NSString *> *)supportedEvents { return @[@"RNWidgetStorageChanged"]; }

- (void)startObserving {
  NSString *group = [NSBundle.mainBundle objectForInfoDictionaryKey:@"RNWAppGroup"] ?: @"group.com.appsent.widgetexample";
  NSString *name = [group stringByAppendingString:@".rnw.storage.changed"];
  CFNotificationCenterAddObserver(CFNotificationCenterGetDarwinNotifyCenter(),
                                  (__bridge void *)self, storageChanged, (__bridge CFStringRef)name,
                                  NULL, CFNotificationSuspensionBehaviorDeliverImmediately);
  // Close the gap between JS's first read and native observer registration.
  [self sendEventWithName:@"RNWidgetStorageChanged" body:nil];
}

- (void)stopObserving {
  CFNotificationCenterRemoveEveryObserver(CFNotificationCenterGetDarwinNotifyCenter(), (__bridge void *)self);
}

@end

#endif
