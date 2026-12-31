const assert = require("assert");
const os = require("os");
const path = require("path");
const WebSocket = require("ws");
const OpenBlockLink = require("../../src/link/src");
const { mayConnect, isAppFile, guardLink, addKey, KEY_HEADER } = require("../../src/main/who-may-connect");

const CPP = "/openblock/cpp", SERIAL = "/openblock/serialport", BLE = "/openblock/ble";
const packaged = { key: "k1" }, unpackaged = { key: "k1", dev: true };

describe("who may connect to the link server", () => {
  it("lets in the app's pages by their key, not by their origin", () => {
    for (const p of [CPP, SERIAL, BLE]) for (const origin of ["null", "file://"]) for (const app of [packaged, unpackaged]) {
      assert.strictEqual(mayConnect(p, { origin }, app), false);
      assert.strictEqual(mayConnect(p, { origin, [KEY_HEADER]: "k2" }, app), false);
      assert.strictEqual(mayConnect(p, { origin, [KEY_HEADER]: "" }, app), false);
      assert.strictEqual(mayConnect(p, { origin, [KEY_HEADER]: "k1" }, app), true);
    }
  });
  it("never works without a key", () => {
    assert.throws(() => mayConnect(CPP, { origin: "null", [KEY_HEADER]: "undefined" }, {}));
  });
  it("gives the website serial and BLE, but no C++ session", () => {
    for (const origin of ["https://nomo-kit.com", "https://www.nomo-kit.com"]) {
      assert.deepStrictEqual([CPP, SERIAL, BLE].map((p) => mayConnect(p, { origin }, packaged)), [false, true, true]);
    }
  });
  it("lets in dev servers only when unpackaged, and programs always", () => {
    for (const port of [8601, 5173, 5174]) {
      assert.strictEqual(mayConnect(CPP, { origin: `http://127.0.0.1:${port}` }, packaged), false);
      assert.strictEqual(mayConnect(CPP, { origin: `http://localhost:${port}` }, unpackaged), true);
    }
    assert.strictEqual(mayConnect(CPP, {}, packaged), true);
  });
  it("refuses other websites", () => {
    for (const origin of ["https://evil.example", "http://nomo-kit.com", "https://nomo-kit.com.evil.example", "https://evil.nomo-kit.com", "http://127.0.0.1:8080"]) {
      for (const p of [CPP, SERIAL, BLE]) assert.strictEqual(mayConnect(p, { origin }, unpackaged), false, origin);
    }
  });

  it("knows the app's own files", () => {
    const root = path.join(os.tmpdir(), "app");
    const url = (...p) => require("url").pathToFileURL(path.join(root, ...p)).href;
    assert.strictEqual(isAppFile(url("src", "gui", "index.html") + "?lang=id#x", root), true);
    assert.strictEqual(isAppFile(url("nomokitjr", "index.html"), root), true);
    for (const u of [url("..", "evil.html"), url("..", "app-evil", "index.html"), "about:srcdoc", "about:blank", "https://nomo-kit.com/", ""]) {
      assert.strictEqual(isAppFile(u, root), false, u);
    }
  });

  it("adds the key only for the app's own frames in the main window", () => {
    let listener;
    const session = { webRequest: { onBeforeSendHeaders: (filter, fn) => { listener = fn; assert.deepStrictEqual(filter.urls, ["ws://127.0.0.1:20111/*"]); } } };
    const appRoot = path.join(os.tmpdir(), "app");
    addKey({ id: 1, session }, { port: 20111, key: "k1", appRoot });
    const own = require("url").pathToFileURL(path.join(appRoot, "src/gui/index.html")).href;
    const keyFor = (details) => { let r; listener({ requestHeaders: { A: "1" }, ...details }, (a) => { r = a.requestHeaders; }); assert.strictEqual(r.A, "1"); return r[KEY_HEADER]; };
    assert.strictEqual(keyFor({ webContentsId: 1, frame: { origin: "file://", url: own } }), "k1");
    assert.strictEqual(keyFor({ webContentsId: 2, frame: { origin: "file://", url: own } }), undefined);
    assert.strictEqual(keyFor({ webContentsId: 1, frame: { origin: "null", url: own } }), undefined); // sandboxed
    assert.strictEqual(keyFor({ webContentsId: 1, frame: { origin: "file://", url: "file:///tmp/evil.html" } }), undefined);
    assert.strictEqual(keyFor({ webContentsId: 1, frame: { origin: "https://nomo-kit.com", url: "https://nomo-kit.com/" } }), undefined);
    assert.strictEqual(keyFor({ webContentsId: 1, frame: null }), undefined);
  });

  it("guards the real server, whatever the bundle itself allows", async () => {
    const link = new OpenBlockLink(os.tmpdir()), refused = [];
    const key = guardLink(link);
    link.on("refused", (c) => refused.push(c));
    let sessions = 0;
    link.on("new-connection", () => sessions++);
    await new Promise((r) => link._httpServer.listen(0, "127.0.0.1", r));
    const attempt = (headers, p = SERIAL) => new Promise((r) => {
      const ws = new WebSocket(`ws://127.0.0.1:${link._httpServer.address().port}${p}`, { headers });
      ws.on("open", () => { ws.close(); r("open"); });
      ws.on("error", (e) => r(e.message));
    });
    try {
      assert.match(await attempt({ origin: "null" }), /401/);
      assert.match(await attempt({ origin: "file://" }, CPP), /401/);
      assert.match(await attempt({ origin: "https://nomo-kit.com" }, `${CPP}?/openblock/serialport`), /401/);
      assert.deepStrictEqual([sessions, refused.length], [0, 3]);
      assert.strictEqual(await attempt({ origin: "file://", [KEY_HEADER]: key }), "open");
      assert.strictEqual(await attempt({ origin: "https://nomo-kit.com" }), "open");
    } finally {
      link.close();
    }
  });
  it("starts no server it cannot guard", () => {
    assert.throws(() => guardLink({ _socketServer: { options: {} } }), /cannot guard/);
    assert.throws(() => guardLink({}));
  });
});

describe("the link server's own check, for the dev link and older apps", () => {
  const { mayConnect: may } = require("../../src/link/src/lib/who-may-connect");
  it("refuses other websites, and C++ for ours", () => {
    for (const origin of ["null", "file://", "http://localhost:8601", undefined]) assert.strictEqual(may(CPP, { origin }), true);
    assert.deepStrictEqual([CPP, SERIAL, BLE].map((p) => may(p, { origin: "https://nomo-kit.com" })), [false, true, true]);
    for (const origin of ["https://evil.example", "https://nomo-kit.com.evil.example"]) for (const p of [CPP, SERIAL, BLE]) assert.strictEqual(may(p, { origin }), false);
  });
});
