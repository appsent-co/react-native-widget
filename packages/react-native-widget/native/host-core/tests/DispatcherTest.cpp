#include <cassert>
#include <iostream>
#include <string>

#include "rnwcore/AsyncPump.h"
#include "rnwcore/BundleBuffer.h"
#include "rnwcore/Dispatcher.h"
#include "rnwcore/Errors.h"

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
  globalThis.__RNWidget.runtime = {};
  var loads = 0;
  globalThis.__RNWidget.runtime.invokeAction = function(name, params, storage) {
    if (name === "sync") return JSON.stringify([params, storage]);
    return globalThis.__RNWidget.host.fetch(name, "{}");
  };
  globalThis.__RNWidget.runtime.load = function(name, ctx) {
    ++loads;
    return Promise.resolve(JSON.stringify({ok:true, data:JSON.parse(ctx)}));
  };
  globalThis.__RNWidget.runtime.render = function(props, options, storage, data) {
    var o = JSON.parse(options);
    if (o.widget === "platform-test") {
      return {error: null, treeJson: JSON.stringify([o.platform, o.osVersion])};
    }
    var error = o.width === 404 ? "bad size" : null;
    return {error: error, treeJson: JSON.stringify([o.width, o.height, o.widget, o.family, o.colorScheme,
                           o.fontScale, o.config, arguments.length, data && JSON.parse(data)])};
  };
  globalThis.__RNWidget.runtime.getPolicy = function(name) {
    return JSON.stringify([name, loads]);
  };
)JS";

int main() {
  assert(errorEnvelopeJson(std::string("\"\\\n\0x", 5)) ==
         R"({"ok":false,"error":"\"\\\u000a\u0000x"})");

  TestLogger logger;
  PlatformHost host;
  host.logger = &logger;
  // Exercise the production JS bundle and native Yoga together. A mock alone
  // cannot catch drift between the bundled entry points and the dispatcher.
  auto example = mmapFile("../../../../example/android/app/src/main/assets/widget.bundle.js");
  assert(example);
  RenderOpts sample;
  sample.width = 300;
  sample.height = 200;
  sample.widgetName = "sample";
  auto rendered = Dispatcher(example, host).renderWithPolicy("{}", sample, "{}");
  assert(rendered.ok && rendered.treeJson.find("\"layout\"") != std::string::npos);

  auto legacy = Dispatcher(bufferFromBytes("void 0;"), host).renderWithPolicy("", sample, "");
  assert(!legacy.ok && legacy.error.find("Rebuild the widget bundle") != std::string::npos);

  Dispatcher dispatcher(bufferFromBytes(kBundle), host);
  RenderOpts opts;
  opts.widgetName = "platform-test";
  opts.platform = "android";
  opts.osVersion = "15";
  auto platform = dispatcher.renderWithPolicy("", opts, "");
  assert(platform.ok && platform.treeJson == R"(["android","15"])");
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

  opts.sizes = {{150, 100, "", "light"}, {150, 100, "", "dark"}};
  logger.boots = 0;
  auto appearances = dispatcher.loadAndRenderWithPolicy("", opts, "", "[1,2]", 500);
  assert(appearances.ok && logger.boots == 1 && appearances.sizeTrees.size() == 2);
  assert(appearances.sizeTrees[0].find("light") != std::string::npos);
  assert(appearances.sizeTrees[1].find("dark") != std::string::npos);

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

  auto initFailure = bufferFromBytes(R"JS(
    __RNWidget.host.fetch("pending", "{}");
    throw new Error("module initialization failed");
  )JS");
  auto error = Dispatcher(initFailure, host).invokeAction("unused", "", "");
  assert(error.find("module initialization failed") != std::string::npos);
  assert(http.cancellations == 4 && !http.lastMailbox->alive);
  auto brokenRender = bufferFromBytes(R"JS(
    __RNWidget.runtime = { render: function() { throw new Error("render threw"); } };
  )JS");
  auto thrown = Dispatcher(brokenRender, host).renderWithPolicy("", sample, "");
  assert(!thrown.ok && thrown.error == "JS error: render threw");
  std::cout << "PASS  Hermes render, configuration, variants, policy and actions\n";
}
