// The example iOS app — the on-simulator proof. It boots the SAME widget.bundle.js
// the Android host runs, through the iOS Hermes host, lays it out with Yoga, and
// renders the resulting tree as SwiftUI on screen. This is the runnable demo that
// stands in for placing the WidgetKit extension on a home screen.

import SwiftUI

@main
struct RNWApp: App {
  var body: some Scene {
    WindowGroup {
      ContentView()
    }
  }
}
