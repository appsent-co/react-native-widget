#include "rnwcore/Errors.h"

#include "rnwcore/PlatformHost.h"

namespace rnwcore {

std::string jsonEscape(const std::string& in) {
  static const char kHex[] = "0123456789abcdef";
  std::string out;
  out.reserve(in.size() + 16);
  for (unsigned char c : in) {
    switch (c) {
      case '"':
        out += "\\\"";
        break;
      case '\\':
        out += "\\\\";
        break;
      case '\b':
        out += "\\b";
        break;
      case '\f':
        out += "\\f";
        break;
      case '\n':
        out += "\\n";
        break;
      case '\r':
        out += "\\r";
        break;
      case '\t':
        out += "\\t";
        break;
      default:
        if (c < 0x20) {
          out += "\\u00";
          out += kHex[(c >> 4) & 0x0f];
          out += kHex[c & 0x0f];
        } else {
          out += static_cast<char>(c);
        }
        break;
    }
  }
  return out;
}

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

std::string actionErrorJson(const std::string& message) {
  return "{\"ok\":false,\"error\":\"" + jsonEscape(message) + "\"}";
}

// FetchEnvelope serialization. Build rules (body-cap, content-type gate,
// header-lowercasing) live in each transport because they touch native response
// types; the field set and serialization are fixed here. The success shape is
// {ok,status,headers,body}; the statusText field is retained on the struct but
// intentionally not serialized, and the JS fetch polyfill reads it defensively.

std::string FetchEnvelope::toJson() const {
  if (!ok) {
    return "{\"ok\":false,\"error\":\"" + jsonEscape(error) + "\"}";
  }
  std::string out = "{\"ok\":true,\"status\":";
  out += std::to_string(status);
  out += ",\"headers\":{";
  bool first = true;
  for (const auto& kv : headers) {
    if (!first) out += ",";
    first = false;
    out += "\"";
    out += jsonEscape(kv.first);  // caller has already lowercased the key
    out += "\":\"";
    out += jsonEscape(kv.second);
    out += "\"";
  }
  out += "},\"body\":\"";
  out += jsonEscape(body);
  out += "\"}";
  return out;
}

std::string FetchEnvelope::errorJson(const std::string& message) {
  return "{\"ok\":false,\"error\":\"" + jsonEscape(message) + "\"}";
}

}  // namespace rnwcore
