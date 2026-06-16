// Decodes the `RefreshPolicy` JSON returned by `__RNW_WIDGET_POLICY(widgetName)`
// and maps it to a WidgetKit `TimelineReloadPolicy` plus the timeline entry dates:
//
//   {kind:'never'}                         -> TimelineReloadPolicy.never
//   {kind:'after',    inMs:Number}         -> .after(now + inMs)
//   {kind:'periodic', everyMs:Number}      -> single rolling entry, .after(now + everyMs)
//   {kind:'atDates',  dates:[epochMs,...]} -> one entry per date, .atEnd
//
// WidgetKit only schedules one wakeup per timeline, so `periodic` is modeled as a
// single rolling entry that asks WidgetKit to reload `everyMs` after now; each
// reload rebuilds the timeline, producing the recurring cadence. `atDates` lays the
// supplied future dates down as entries and uses `.atEnd` so WidgetKit reloads once
// the last one passes. System throttling applies to background reloads regardless,
// so this is a best-effort hint.

import Foundation
import WidgetKit

/// The author-declared refresh cadence, decoded from `__RNW_WIDGET_POLICY`.
/// Mirrors the JS `RefreshPolicy` discriminated union.
public enum RefreshPolicy: Equatable, Sendable {
  /// No auto-refresh; re-renders are driven by action reloads / app push.
  case never
  /// Refresh once, `inMs` milliseconds from now.
  case after(inMs: Double)
  /// Refresh repeatedly, every `everyMs` milliseconds (best-effort cadence).
  case periodic(everyMs: Double)
  /// Refresh at the given absolute epoch-millisecond timestamps.
  case atDates(dates: [Double])

  /// Decode the RefreshPolicy JSON the host returns. Unknown / malformed input
  /// (including the host's `{"kind":"never"}` failure default) decodes to
  /// `.never`, so a bad policy never schedules a refresh and never throws.
  public static func decode(_ json: String) -> RefreshPolicy {
    guard
      let data = json.data(using: .utf8),
      let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let kind = obj["kind"] as? String
    else {
      return .never
    }
    switch kind {
    case "never":
      return .never
    case "after":
      guard let inMs = (obj["inMs"] as? NSNumber)?.doubleValue else { return .never }
      return .after(inMs: inMs)
    case "periodic":
      guard let everyMs = (obj["everyMs"] as? NSNumber)?.doubleValue else { return .never }
      return .periodic(everyMs: everyMs)
    case "atDates":
      // epoch-millisecond timestamps; keep order, drop non-numeric entries.
      let raw = (obj["dates"] as? [Any]) ?? []
      let dates = raw.compactMap { ($0 as? NSNumber)?.doubleValue }
      return dates.isEmpty ? .never : .atDates(dates: dates)
    default:
      return .never
    }
  }

  /// The WidgetKit reload policy for a timeline built `now`. See the file header
  /// for the per-kind mapping.
  public func timelineReloadPolicy(now: Date = Date()) -> TimelineReloadPolicy {
    switch self {
    case .never:
      return .never
    case .after(let inMs):
      return .after(now.addingTimeInterval(inMs / 1000.0))
    case .periodic(let everyMs):
      // Single rolling entry: ask WidgetKit to reload everyMs after now; each
      // reload rebuilds the timeline, yielding the recurring cadence.
      return .after(now.addingTimeInterval(everyMs / 1000.0))
    case .atDates:
      // Entries are laid down at the supplied dates (see entryDates); reload
      // once the last one passes.
      return .atEnd
    }
  }

  /// The dates the provider should lay timeline entries down at, given the cell's
  /// freshly produced render at `now`. For every kind except `atDates` this is a
  /// single entry at `now` (WidgetKit then reloads per `timelineReloadPolicy`);
  /// for `atDates` it is `now` followed by each future declared date (so the
  /// widget shows the current render immediately and updates at each timestamp).
  public func entryDates(now: Date = Date()) -> [Date] {
    switch self {
    case .never, .after, .periodic:
      return [now]
    case .atDates(let dates):
      // Convert epoch-ms -> Date, keep only future dates (past ones are no-ops),
      // sort ascending, and always include `now` so there's a current entry.
      let future = dates
        .map { Date(timeIntervalSince1970: $0 / 1000.0) }
        .filter { $0 > now }
        .sorted()
      return [now] + future
    }
  }
}
