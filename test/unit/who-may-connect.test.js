const assert = require("assert");
const WebSocket = require("ws");
const OpenBlockLink = require("../../src/link/src");
const { mayConnect, KEY_HEADER } = require("../../src/link/src/lib/who-may-connect");

const CPP = "/openblock/cpp", SERIAL = "/openblock/serialport";

describe("who may connect to the link server", () => {
  it("lets in the app's pages by their key, not by their origin", () => {
    for (const path of [CPP, SERIAL]) for (const origin of ["null", "file://"]) {
      assert.strictEqual(mayConnect(path, { origin }, "k1"), false);
      assert.strictEqual(mayConnect(path, { origin, [KEY_HEADER]: "k2" }, "k1"), false);
      assert.strictEqual(mayConnect(path, { origin, [KEY_HEADER]: "k1" }, "k1"), true);
      assert.strictEqual(mayConnect(path, { origin }), true); // no key: the dev link
    }
  });
  it("has the same header name on both sides", () => {
    assert.ok(require("fs").readFileSync(require.resolve("../../src/main/link"), "utf8").includes(`KEY_HEADER = "${KEY_HEADER}"`));
  });
  it("knows the website, the dev servers and programs", () => {
    const may = (origin) => [CPP, SERIAL].map((path) => mayConnect(path, { origin }, "k1"));
    assert.deepStrictEqual(may("https://nomo-kit.com"), [false, true]);
    assert.deepStrictEqual(may("http://127.0.0.1:8601"), [true, true]);
    assert.deepStrictEqual(may(undefined), [true, true]);
    for (const origin of ["https://evil.example", "http://nomo-kit.com", "https://nomo-kit.com.evil.example", "http://127.0.0.1:8080"]) assert.deepStrictEqual(may(origin), [false, false], origin);
  });
  it("refuses a page before it gets a session", async () => {
    const link = new OpenBlockLink(require("os").tmpdir(), undefined, "k1"), refused = [];
    link.on("refused", (c) => refused.push(c));
    let sessions = 0;
    link.on("new-connection", () => sessions++);
    await new Promise((r) => link._httpServer.listen(0, "127.0.0.1", r));
    const url = `ws://127.0.0.1:${link._httpServer.address().port}${SERIAL}`;
    const attempt = (headers) => new Promise((r) => { const ws = new WebSocket(url, { headers }); ws.on("open", () => { ws.close(); r("open"); }); ws.on("error", (e) => r(e.message)); });
    assert.match(await attempt({ origin: "null" }), /401/);
    assert.deepStrictEqual([sessions, refused], [0, [{ pathname: SERIAL, origin: "null" }]]);
    assert.strictEqual(await attempt({ origin: "file://", [KEY_HEADER]: "k1" }), "open");
    link.close();
  });
});
