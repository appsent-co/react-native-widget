// Installers for the host-global surface (console, scheduling, fetch).
//
// All globals are installed through JSI host functions rather than by
// evaluating JS source: a lean Hermes VM has its parser/compiler stripped and
// cannot evaluate JS source, so every global must be installed via JSI or
// shipped as bytecode. The console installer routes through the injected Logger
// seam so the platform's logging backend stays out of this header.

#pragma once

#include <jsi/jsi.h>

#include "rnwcore/PlatformHost.h"  // rnwcore::Logger

namespace rnwcore {

namespace jsi = facebook::jsi;

// Holds the owner-thread-only Pending table the fetch executor captures into.
// Forward-declared (defined in AsyncPump.h) so this header stays free of pump
// internals.
struct LoadState;

// Native supplies host capabilities, the evaluated bundle supplies runtime methods.
void installWidgetBridge(jsi::Runtime& rt);
jsi::Object widgetHost(jsi::Runtime& rt);
jsi::Object widgetRuntime(jsi::Runtime& rt);

// Bootstrap logging before the first widget module runs.
void installConsole(jsi::Runtime& rt, Logger& logger);

// Install the scheduling globals a bare Hermes runtime lacks: Hermes powers
// Promises but exposes no global `queueMicrotask` and has no timers. The widget
// render is a synchronous one-shot, so queueMicrotask/setTimeout enqueue onto
// Hermes' own microtask queue via Promise.resolve().then(cb); setTimeout
// ignores its delay and returns a dummy id; setInterval is a no-op returning 0;
// clearTimeout/clearInterval are no-ops.
void installScheduling(jsi::Runtime& rt);

// Install globalThis.__RNWidget.host.fetch(url, optsJson) -> Promise<string> as a JSI host
// fn. Must be installed BEFORE evaluating the JS bundle, because the `fetch`
// polyfill gates on the presence of host.fetch. The executor's resolve/reject
// are captured into `loadState.pendings` (owner-thread-only); per-render budget
// (kFetchBudget) and concurrency (kMaxConcurrent) are enforced; the transport
// call goes through the injected HttpClient, which on completion pushes the
// FetchEnvelope JSON into the mailbox from an arbitrary HTTP thread (POD-only,
// never JSI).
//
// `transport` timeouts are already applied to the client before boot, so the
// installer does not re-apply them; it takes the value only so a future
// transport needing per-request timeouts has it available.
void installFetch(jsi::Runtime& rt, LoadState& loadState, HttpClient& http,
                  const TransportTimeouts& transport);

}  // namespace rnwcore
