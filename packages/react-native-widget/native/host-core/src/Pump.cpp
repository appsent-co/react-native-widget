// Bodies of settlePass / pumpLoad / extractLoadData: a bounded-wait drain loop
// with GC-safepoint slices and lost-wakeup-safe parking. Platform-independent.

#include "rnwcore/AsyncPump.h"

#include <chrono>

namespace rnwcore {

// Drain completed HTTP jobs and resolve their JS promises (owner thread only).
// We always RESOLVE (even {ok:false}) — the JS fetch polyfill turns
// env.ok===false into a thrown Error, so the loader's try/catch is the single
// error route.
void settlePass(jsi::Runtime& rt, LoadState& state) {
  std::vector<Job> drained;
  {
    std::lock_guard<std::mutex> lock(state.mailbox->mtx);
    drained.swap(state.mailbox->jobs);
  }
  for (auto& job : drained) {
    // Every delivered job is one completed in-flight request, so decrement the
    // concurrency counter unconditionally — even when its Pending was already
    // resolved/erased (a late or duplicate completion). Decrementing only on a
    // matched Pending would slowly leak the kMaxConcurrent budget.
    if (state.inFlight > 0) state.inFlight--;
    auto it = state.pendings.find(job.id);
    if (it == state.pendings.end()) continue;
    try {
      it->second.resolve.call(rt, jsi::String::createFromUtf8(rt, job.payload));
    } catch (...) {
    }
    state.pendings.erase(it);
  }
}

// The bounded-wait pump. Drives the loader's promise to settlement (or the
// deadline) without ever touching JSI off the owner thread and without a
// lost-wakeup: `jobs` is read under the SAME mutex the completion writes it
// under, and a non-empty queue is always drained before honoring the deadline.
// 50ms slices keep the mutator at a GC safepoint ~20x/sec.
void pumpLoad(jsi::Runtime& rt, LoadState& state, int deadlineMs) {
  using clock = std::chrono::steady_clock;
  const auto deadline = clock::now() + std::chrono::milliseconds(deadlineMs);
  constexpr auto kSlice = std::chrono::milliseconds(50);
  int noProgress = 0;
  for (;;) {
    // (A) advance JS in bounded slices so a re-arming microtask can't trap us.
    while (!rt.drainMicrotasks(kMicrotaskBudget) && clock::now() < deadline) {
    }
    // (B) resolve any completed HTTP jobs; their reactions run on the next (A).
    settlePass(rt, state);
    // (C) settled or out of time?
    if (state.settled) break;
    if (clock::now() >= deadline) break;
    // (D) decide whether to park.
    std::unique_lock<std::mutex> lock(state.mailbox->mtx);
    if (!state.mailbox->jobs.empty()) {
      continue;  // a completion landed during (A)/(B); loop (lock releases)
    }
    if (state.pendings.empty()) {
      // Nothing in flight and not settled: drain to a fixed point, then bail if
      // truly stuck (a bare unresolved promise with no pending fetch).
      lock.unlock();
      rt.drainMicrotasks(kMicrotaskBudget);
      settlePass(rt, state);
      if (state.settled) break;
      if (++noProgress >= 64) break;
      continue;
    }
    // (E) park, bounded to a slice, predicate-form (closes lost/spurious
    // wakeup).
    const auto now = clock::now();
    if (now >= deadline) break;
    auto remaining =
        std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now);
    auto wait = remaining < kSlice ? remaining : kSlice;
    state.mailbox->cv.wait_for(lock, wait, [&] {
      return !state.mailbox->jobs.empty() || !state.mailbox->alive ||
             state.mailbox->shuttingDown;
    });
    // lock releases at scope end; loop re-drains + re-settles + re-checks deadline.
  }
}

// Pull `data` out of the {ok,data} load envelope, re-stringified, using the
// runtime's own JSON. Returns "" when ok:false / data null / no loader (so the
// render falls through to its placeholder / existing state).
std::string extractLoadData(jsi::Runtime& rt, const std::string& envelopeJson) {
  try {
    auto envelope = jsi::Value::createFromJsonUtf8(
        rt, reinterpret_cast<const uint8_t*>(envelopeJson.data()), envelopeJson.size());
    if (!envelope.isObject()) return {};
    auto object = envelope.getObject(rt);
    auto ok = object.getProperty(rt, "ok");
    if (!ok.isBool() || !ok.getBool()) return {};
    auto data = object.getProperty(rt, "data");
    if (data.isNull() || data.isUndefined()) return {};
    auto stringify = rt.global().getPropertyAsObject(rt, "JSON")
                         .getPropertyAsFunction(rt, "stringify");
    return stringify.call(rt, data).asString(rt).utf8(rt);
  } catch (...) {
    return "";
  }
}

}  // namespace rnwcore
