// JSON escaping plus the error-card and action-error producers. Pure string
// work — no platform or JSI dependencies.

#pragma once

#include <string>

namespace rnwcore {

// Minimal JSON string escaper (quote, backslash, \n, \r, \t).
std::string jsonEscape(const std::string& in);

// Error card as SerializedNode[] (a red View > Text), in the literal form both
// renderers consume, so a native-side failure still draws something instead of
// a blank widget.
std::string errorCardJson(const std::string& message);

// The action-path failure envelope: {"ok":false,"error":"..."}.
std::string actionErrorJson(const std::string& message);

}  // namespace rnwcore
