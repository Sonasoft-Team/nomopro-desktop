const assert = require("assert");
const path = require("path");
const { pathToFileURL } = require("url");
const { isIdeUrl, isIdeSender, ideOnly } = require("../../src/main/ide-frame");

const appRoot = path.resolve(__dirname, "..", "..");
const file = (...p) => pathToFileURL(path.join(appRoot, ...p)).href;
const IDE = file("src", "gui", "index.html");
const OTHERS = [
  file("src", "gui", "nomokit-ml", "index.html"),
  file("src", "gui", "nomokit-cpp", "index.html"),
  file("src", "gui", "nomokit-sim", "index.html"),
  file("nomokitjr", "index.html"),
  file("src", "loading", "index.html"),
  "file:///tmp/src/gui/index.html",
  "https://nomo-kit.com/", "about:blank", "about:srcdoc", "", undefined,
];
const event = (url, top = true) => {
  const frame = { url };
  return { senderFrame: frame, sender: { mainFrame: top ? frame : { url: IDE } } };
};

describe("which frame may run Python", () => {
  it("the IDE page, bundled or updated in place", () => {
    assert.strictEqual(isIdeUrl(IDE, { appRoot }), true);
    assert.strictEqual(isIdeUrl(IDE + "?locale=id#editor", { appRoot }), true);
    for (const u of OTHERS) assert.strictEqual(isIdeUrl(u, { appRoot, dev: true }), false, String(u));
  });
  it("the GUI dev server only when unpackaged", () => {
    assert.strictEqual(isIdeUrl("http://127.0.0.1:8601/", { appRoot, dev: true }), true);
    assert.strictEqual(isIdeUrl("http://127.0.0.1:8601/", { appRoot }), false);
    assert.strictEqual(isIdeUrl("http://127.0.0.1:8601/nomokit-sim/index.html", { appRoot, dev: true }), false);
  });
  it("only its top frame", () => {
    assert.strictEqual(isIdeSender(event(IDE), { appRoot }), true);
    assert.strictEqual(isIdeSender(event(IDE, false), { appRoot }), false);
    assert.strictEqual(isIdeSender({ senderFrame: null, sender: {} }, { appRoot }), false);
  });
  it("handlers refuse the others before running anything", () => {
    const handlers = {}, ran = [];
    const guarded = ideOnly(
      { handle: (c, f) => { handlers[c] = f; }, on: (c, f) => { handlers[c] = f; } },
      () => ({ appRoot }),
    );
    guarded.handle("run", (e, a) => { ran.push(a); return "ran"; });
    guarded.on("sync", (e, a) => { ran.push(a); e.returnValue = "ran"; });
    for (const u of OTHERS) assert.throws(() => handlers.run(event(u), "x"), /not allowed/);
    const refused = event(OTHERS[0]);
    handlers.sync(refused, "x");
    assert.strictEqual(refused.returnValue, null);
    assert.deepStrictEqual(ran, []);
    assert.strictEqual(handlers.run(event(IDE), "y"), "ran");
    const ok = event(IDE);
    handlers.sync(ok, "z");
    assert.deepStrictEqual([ok.returnValue, ran], ["ran", ["y", "z"]]);
  });
});
