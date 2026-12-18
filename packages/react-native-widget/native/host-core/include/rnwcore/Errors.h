// JSON escaping plus the error-card and action-error producers. Pure string
// work — no platform or JSI dependencies.

#pragma once

#include <string>

namespace rnwcore {

// Error card as SerializedNode[] (a red View > Text), in the literal form both
// renderers consume, so a native-side failure still draws something instead of
// a blank widget.
std::string errorCardJson(const std::string& message);

// Shared action, loader and network failure envelope: {"ok":false,"error":"..."}.
std::string errorEnvelopeJson(const std::string& message);

}  // namespace rnwcore
