#include "rnwcore/Errors.h"

namespace rnwcore {

namespace {
// Errors can occur before Hermes boots or after it exits. Only these two
// fixed fallback messages need JSON quoting without a VM or platform SDK.
std::string jsonEscape(const std::string& in) {
  constexpr char kHex[] = "0123456789abcdef";
  std::string out;
  out.reserve(in.size());
  for (unsigned char c : in) {
    if (c < 0x20) {
      out += "\\u00";
      out += kHex[c >> 4];
      out += kHex[c & 15];
    } else {
      if (c == '"' || c == '\\') out += '\\';
      out += static_cast<char>(c);
    }
  }
  return out;
}
}  // namespace

// Minimal error card matching the SerializedNode[] shape the renderers consume,
// using canonical rgba(...) colors (the only format native Style parsers accept)
// so a native-side failure draws cleanly in DEBUG builds.
std::string errorCardJson(const std::string& message) {
  const std::string escaped = jsonEscape(message);
  return "[{\"tag\":1,\"kind\":\"element\",\"type\":\"View\",\"props\":{\"style\""
         ":{\"padding\":12,\"backgroundColor\":\"rgba(127,29,29,1)\"}},\"children\":[{"
         "\"tag\":2,\"kind\":\"element\",\"type\":\"Text\",\"props\":{\"style\":"
         "{\"color\":\"rgba(254,202,202,1)\",\"fontSize\":12}},\"children\":[{\"tag\":3,"
         "\"kind\":\"text\",\"text\":\"" +
         escaped + "\"}]}]}]";
}

std::string errorEnvelopeJson(const std::string& message) {
  return "{\"ok\":false,\"error\":\"" + jsonEscape(message) + "\"}";
}

}  // namespace rnwcore
