// WidgetStorage — the widget's persistent state, the iOS sibling of
// android/.../WidgetStorage.kt (DataStore). Same "snapshot in, data out"
// contract: the host loads the persisted blob and passes it into a render/action
// call; an action's writes come back as the result's `state`, which we persist;
// the re-render reads the new value. The whole state is ONE JSON blob — JS owns
// the shape, native is schema-agnostic.
//
// Backed by an App Group's UserDefaults so the app and the widget extension
// share one container (the analogue of the single DataStore per process).

import Foundation
import os

public enum RNWidgetStorage {
  private static let log = Logger(subsystem: "com.appsent.widget", category: "storage")

  /// App Group shared between the host app and its widget extension. On the
  /// simulator this resolves to a local suite even without a provisioning
  /// profile; falls back to standard defaults if the suite is unavailable.
  ///
  /// Resolved from the `RNWAppGroup` Info.plist key, which the
  /// `@appsent-co/react-native-widget` config plugin writes into BOTH the host
  /// app and the widget extension Info.plist (from the plugin's `appGroup`
  /// option, default `group.<ios.bundleIdentifier>`). This keeps the runtime
  /// suite name in lockstep with the entitlement value the plugin grants,
  /// regardless of bundle id. Falls back to the example's group only when the
  /// key is absent (e.g. a hand-rolled target that didn't set it).
  public static let appGroup: String =
    (Bundle.main.object(forInfoDictionaryKey: "RNWAppGroup") as? String)
      ?? "group.com.appsent.widgetexample"
  private static let key = "rnw_widget_state"

  private static var defaults: UserDefaults {
    if let suite = UserDefaults(suiteName: appGroup) {
      return suite
    }
    // The App Group container is unavailable (e.g. unsigned build with the
    // entitlement unapplied). We fall back to standard defaults so the in-app
    // demo still works, but the app<->extension sharing won't — make that loud.
    log.error("App Group '\(appGroup, privacy: .public)' unavailable; falling back to standard defaults (app/extension storage will NOT be shared)")
    return .standard
  }

  /// The persisted JSON blob (a JSON object string), or "{}" if unset.
  public static func load() -> String {
    defaults.string(forKey: key) ?? "{}"
  }

  /// Persist the mutated state blob produced by an action.
  public static func save(_ json: String) {
    defaults.set(json, forKey: key)
  }

  /// Reset (handy for demos / tests).
  public static func clear() {
    defaults.removeObject(forKey: key)
  }
}
