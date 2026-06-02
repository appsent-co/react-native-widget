// The interactive-widget action loop — the iOS sibling of the Android
// PendingIntent broadcast → BaseWidgetProvider.onReceive → one-shot Hermes →
// WidgetStorage → reload path.
//
// On iOS 17+, a widget's `Button(intent:)` runs this AppIntent's `perform()` in
// the widget extension process when tapped. We boot a one-shot Hermes to run the
// action handler (which mutates WidgetStorage), persist the new state, and ask
// WidgetKit to reload — the next render reads the updated value and the number
// ticks up on screen. Same "snapshot in, data out" model as the renderer.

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
    // Runs in the extension process; Bundle.main is the .appex (which embeds
    // widget.bundle.js). Invoke persists any mutated state internally.
    _ = RNWidgetRuntime.invoke(name: name, paramsJSON: paramsJSON)
    WidgetCenter.shared.reloadAllTimelines()
    return .result()
  }
}
