#include <cassert>
#include <iostream>
#include <string>

#include "rnwcore/AsyncPump.h"
#include "rnwcore/BundleBuffer.h"
#include "rnwcore/Dispatcher.h"

using namespace rnwcore;

struct TestLogger : Logger {
  int boots = 0;
  void mark(const char* phase) override {
    if (std::string(phase) == "before-boot") ++boots;
  }
  void log(Level, const std::string& message) override {
    std::cerr << message << '\n';
  }
};

struct TestHttp : HttpClient {
  std::shared_ptr<Mailbox> lastMailbox;
  int cancellations = 0;

  void start(uint64_t id, const std::string& url, const std::string&,
             std::shared_ptr<Mailbox> mailbox) override {
    lastMailbox = mailbox;
    if (url == "ready") mailbox->deliver(id, R"({"ok":true,"body":"done"})");
  }

  void cancelAll() override { ++cancellations; }
};

// Echo the render arguments across JSI, including the optional loader result.
constexpr auto kBundle = R"JS(
  var loads = 0;
  globalThis.__RNW_ACTIONS = {
    invoke: function(name, params, storage) {
      if (name === "sync") return JSON.stringify([params, storage]);
      return globalThis.__RNW_FETCH(name, "{}");
    }
  };
  globalThis.__RNW_LOAD = function(name, ctx) {
    ++loads;
    return Promise.resolve(JSON.stringify({ok:true, data:JSON.parse(ctx)}));
  };
  globalThis.__RNW_WIDGET_RENDER = function(props, options, storage, data) {
    var o = JSON.parse(options);
    globalThis.__RNW_LAST_ERROR = o.width === 404 ? "bad size" : null;
    return JSON.stringify([o.width, o.height, o.widget, o.family, o.colorScheme,
                           o.fontScale, o.config, arguments.length, data && JSON.parse(data)]);
  };
  globalThis.__RNW_WIDGET_POLICY = function(name) {
    return JSON.stringify([name, loads]);
  };
)JS";

int main() {
  TestLogger logger;
  PlatformHost host;
  host.logger = &logger;
  Dispatcher dispatcher(bufferFromBytes(kBundle), host);
  RenderOpts opts;
  opts.width = 150.9;
  opts.height = 110;
  opts.widgetName = "w\"id";
  opts.family = "small";
  opts.fontScale = 1.25;
  opts.colorScheme = "dark";

  for (const auto* invalid : {"", "{}", "[]", "null", "{broken}", "{}{}", "42"}) {
    opts.configJson = invalid;
    auto result = dispatcher.renderWithPolicy("", opts, "");
    assert(result.ok);
    assert(result.treeJson == R"([150,110,"w\"id","small","dark",1.25,null,3,null])");
  }

  opts.configJson = R"({"name":"Lyon"})";
  opts.renderBothColorSchemes = true;
  auto dual = dispatcher.renderWithPolicy("", opts, "");
  assert(dual.ok);
  assert(dual.treeJson == R"([150,110,"w\"id","small","light",1.25,{"name":"Lyon"},3,null])");
  assert(dual.darkTreeJson == R"([150,110,"w\"id","small","dark",1.25,{"name":"Lyon"},3,null])");

  opts.sizes = {{150, 100, ""}, {300, 200, "large"}};
  logger.boots = 0;
  auto batch = dispatcher.loadAndRenderWithPolicy("", opts, "", "[1,2]", 500);
  assert(batch.ok && logger.boots == 1 && batch.sizeTrees.size() == 2);
  assert(batch.policyJson == R"(["w\"id",1])");
  assert(batch.treeJson == batch.sizeTrees.front());
  assert(batch.sizeTrees[0] == R"([150,100,"w\"id","small","dark",1.25,{"name":"Lyon"},4,[1,2]])");
  assert(batch.sizeTrees[1] == R"([300,200,"w\"id","large","dark",1.25,{"name":"Lyon"},4,[1,2]])");

  opts.sizes = {{100, 100, ""}, {404, 100, ""}, {600, 100, ""}};
  auto failed = dispatcher.renderWithPolicy("", opts, "");
  assert(!failed.ok && failed.error == "bad size");
  assert(failed.sizeTrees.size() == 2 && failed.treeJson == failed.sizeTrees.back());
  TestHttp http;
  host.http = &http;
  assert(dispatcher.invokeAction("sync", "", "") == R"(["{}","{}"])");
  assert(dispatcher.invokeAction("ready", "", "") == R"({"ok":true,"body":"done"})");
  assert(dispatcher.invokeAction("timeout", "", "", 5) ==
         R"({"ok":false,"error":"action timed out"})");
  assert(http.cancellations == 3);
  http.lastMailbox->deliver(1, "late response");
  assert(http.lastMailbox->jobs.empty());
  std::cout << "PASS  Hermes render, configuration, variants, policy and actions\n";
}
