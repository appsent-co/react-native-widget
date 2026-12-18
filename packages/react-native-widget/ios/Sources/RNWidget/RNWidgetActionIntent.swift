// The interactive-widget action loop — the iOS sibling of the Android
// PendingIntent broadcast -> WidgetActionReceiver -> one-shot Hermes ->
// WidgetStorage -> reload path.
//
// On iOS 17+, a widget's `Button(intent:)` runs this AppIntent's `perform()` in
// the widget extension process when tapped. Runs off the main actor via
// `Task.detached` so both synchronous actions and async actions (`await fetch()`)
// execute safely without blocking UI threads.

import AppIntents
import WidgetKit

@available(iOS 17.0, *)
public struct RNWidgetActionIntent: AppIntent {
  public static var title: LocalizedStringResource = "Widget Action"
  public static var isDiscoverable: Bool = false

  /// The registered action name (matches a `defineAction` in the JS bundle).
  @Parameter(title: "name") public var name: String
  /// The bound params, as a JSON object string (the descriptor's `params`).
  @Parameter(title: "params") public var paramsJSON: String

  public init() {
    self.name = ""
    self.paramsJSON = "{}"
  }

  public init(name: String, paramsJSON: String) {
    self.name = name
    self.paramsJSON = paramsJSON
  }

  public func perform() async throws -> some IntentResult {
    let actionName = name
    let actionParams = paramsJSON
    // Run off the main thread so async actions awaiting network requests never
    // block @MainActor; invoke persists diff-merged state atomically.
    await Task.detached(priority: .userInitiated) {
      _ = RNWidgetRuntime.invoke(name: actionName, paramsJSON: actionParams)
    }.value
    WidgetCenter.shared.reloadAllTimelines()
    return .result()
  }
}
