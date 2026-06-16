// Async load pump + Mailbox (the cross-thread state).
//
// Owner-thread-only structures (LoadState/Pending) hold the only jsi::Functions;
// the Mailbox is the only cross-thread object (POD-only) and is held by
// shared_ptr so it outlives the runtime. Platform HTTP details live behind
// HttpClient (see PlatformHost.h).

#pragma once

#include <condition_variable>
#include <cstdint>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

#include <jsi/jsi.h>

namespace rnwcore {

namespace jsi = facebook::jsi;

// The FetchEnvelope::toJson() output the JS fetch polyfill expects.
struct Job {
  uint64_t id;
  std::string payload;
};

// Cross-thread, POD-only. Held by shared_ptr (captured by the platform HTTP
// completion) so it outlives the runtime: a cancelled/late completion pushes
// into valid memory and is dropped via `alive`.
struct Mailbox {
  std::mutex mtx;
  std::condition_variable cv;
  std::vector<Job> jobs;
  bool alive = true;          // false once teardown begins; late jobs dropped
  bool shuttingDown = false;

  // Called by the platform HttpClient. Drops the job if the mailbox is no longer
  // alive (teardown in flight).
  void deliver(uint64_t id, std::string payload) {
    {
      std::lock_guard<std::mutex> lk(mtx);
      if (!alive) return;
      jobs.push_back(Job{id, std::move(payload)});
    }
    cv.notify_all();
  }
};

struct Pending {
  jsi::Function resolve;
  jsi::Function reject;  // unused by contract (we resolve {ok:false}); symmetric
};

// Owner-thread-only. jsi::Functions live only in `pendings`, never captured by
// any platform callback (those capture only the Mailbox shared_ptr + integer id).
struct LoadState {
  std::unordered_map<uint64_t, Pending> pendings;  // jsi::Functions live ONLY here
  uint64_t nextLocalId = 1;
  std::shared_ptr<Mailbox> mbx;
  bool settled = false;
  bool tearingDown = false;
  std::optional<std::string> loadResult;
  int fetchCount = 0;
  int inFlight = 0;
};

constexpr int kMicrotaskBudget = 2048;
constexpr int kFetchBudget = 16;    // max requests per boot (runaway guard)
constexpr int kMaxConcurrent = 2;   // max in-flight at once

// Owner-thread-only. Drain completed HTTP jobs; resolve matching Pending; dec
// inFlight. Always resolves (even {ok:false}) — the JS fetch polyfill maps
// env.ok===false to a thrown Error.
void settlePass(jsi::Runtime& rt, LoadState& st);

// Bounded-wait pump to a deadline. Invariants:
//   (A) drainMicrotasks(kMicrotaskBudget) in a bounded loop, so a re-arming
//       microtask can't trap us past the deadline
//   (B) settlePass (reactions run on next (A))
//   (C) break on settled or deadline
//   (D) read jobs under the same mutex the completion writes, to avoid a lost
//       wakeup; a non-empty queue is always drained before honoring the deadline
//   (E) cv.wait_for in predicate form, sliced to 50ms (GC safepoint cadence),
//       woken by jobs/!alive/shuttingDown
//   plus a noProgress fixed-point bail (>=64) for a bare unresolved promise.
void pumpLoad(jsi::Runtime& rt, LoadState& st, int deadlineMs);

// JSON.parse the {ok,data} envelope via the runtime's own JSON, re-stringify
// data. Returns "" when ok:false or data is null.
std::string extractLoadData(jsi::Runtime& rt, const std::string& envelopeJson);

}  // namespace rnwcore
