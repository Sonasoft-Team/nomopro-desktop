const assert = require("assert");
const { newWindowAction, guardNewWindows } = require("../../src/main/new-windows");

describe("windows a page opens", () => {
  it("links go to the browser, an empty window may open, anything else not", () => {
    for (const u of ["https://nomo-kit.com/x", "http://example.com"]) assert.strictEqual(newWindowAction(u), "browser");
    for (const u of ["about:blank", ""]) assert.strictEqual(newWindowAction(u), "empty");
    for (const u of ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,x", "smb://host/share", "ms-settings:x", "/projects/1", "blob:null/1"]) {
      assert.strictEqual(newWindowAction(u), "deny", u);
    }
  });
  it("the empty window gets no preload, opens nothing and goes nowhere", () => {
    let handler, created;
    const opened = [];
    guardNewWindows({ setWindowOpenHandler: (h) => { handler = h; }, on: (_, f) => { created = f; } }, { openExternal: (u) => { opened.push(u); } });
    assert.deepStrictEqual(handler({ url: "https://nomo-kit.com/" }), { action: "deny" });
    assert.deepStrictEqual(handler({ url: "file:///x" }), { action: "deny" });
    assert.deepStrictEqual(opened, ["https://nomo-kit.com/"]);
    const empty = handler({ url: "about:blank" });
    assert.strictEqual(empty.action, "allow");
    assert.ok("preload" in empty.overrideBrowserWindowOptions.webPreferences && !empty.overrideBrowserWindowOptions.webPreferences.preload); // not inherited
    let childHandler; const on = {};
    created({ webContents: { setWindowOpenHandler: (h) => { childHandler = h; }, on: (n, f) => { on[n] = f; } } });
    assert.deepStrictEqual(childHandler({ url: "https://nomo-kit.com/" }), { action: "deny" });
    let stopped = 0;
    on["will-navigate"]({ preventDefault: () => stopped++ });
    assert.strictEqual(stopped, 1);
  });
});
