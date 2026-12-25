const assert = require("assert");
const net = require("net");
const dgram = require("dgram");
const { createNomoSimNet, isAllowed, OP, EV } = require("../../src/main/nomosim-net");

const INTERNET = "93.184.216.34"; // stands for the test's own server on 127.0.0.1

function record(op, id, data = Buffer.alloc(0), port = 0, flags = 0) {
  const b = Buffer.alloc(12 + ((data.length + 3) & ~3));
  b[0] = op; b[1] = flags; b.writeUInt16LE(port, 2); b.writeUInt32LE(id, 4); b.writeUInt32LE(data.length, 8); Buffer.from(data).copy(b, 12);
  return new Uint8Array(b);
}
const ip = (s) => Buffer.from(s.split(".").map(Number));
const number = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };

describe("nomosim-net", () => {
  let sent, wake, sim, servers;
  const allow = async () => true, settled = () => new Promise((r) => setTimeout(r, 5));
  beforeEach(() => {
    sent = []; wake = () => {}; servers = [];
    sim = createNomoSimNet({
      send: (m) => { sent.push(m); wake(); }, ask: allow, dgram, os: { networkInterfaces: () => ({ en0: [{ family: "IPv4", address: "141.20.5.9", netmask: "255.255.0.0" }] }) },
      net: { connect: (o) => net.connect({ ...o, host: o.host === INTERNET ? "127.0.0.1" : "0.0.0.0" }), createServer: net.createServer },
      dns: { lookup: (name, _o, cb) => (name === "ok.example" ? cb(null, [{ address: "1.2.3.4" }]) : cb({ code: "ENOTFOUND" })) },
    });
  });
  afterEach(() => { sim.close(); servers.forEach((s) => s.close()); });

  const events = () => sent.flatMap((m) => m.events || []);
  const until = async (test) => { while (!test()) await new Promise((r) => { wake = r; }); };
  const serve = (onSocket) => new Promise((r) => { const s = net.createServer(onSocket); servers.push(s); s.listen(0, "127.0.0.1", () => r(s.address().port)); });

  it("keeps local names to itself, and survives impossible ones", async () => {
    const out = [], ended = [];
    const real = createNomoSimNet({ send: (m) => { out.push(...m.events); wake(); }, ask: allow, closed: () => ended.push(1), net, dgram, dns: require("dns"), os: { networkInterfaces: () => ({}) } });
    real.take(record(OP.RESET, 1));
    for (let i = 0; i < 10; i++) real.take(record(OP.RESOLVE, i, Buffer.from("a\0b"), 1));
    for (const name of ["localhost", "::1", "127.0.0.1"]) real.take(record(OP.RESOLVE, 20, Buffer.from(name), 1));
    while (out.length < 13) await new Promise((r) => { wake = r; });
    assert.ok(out.every((e) => e[0] === EV.UNRESOLVED));
    real.close();
    assert.strictEqual(ended.length, 2);
  });

  it("lets the board's page reach only its board", () => {
    const { isBoards } = require("../../src/main/nomosim-page"), door = "http://127.0.0.1:5000/";
    assert.deepStrictEqual(["http://127.0.0.1:5000/a", "ws://127.0.0.1:5000/ws", "ws://127.0.0.1:20111/x", "http://127.0.0.1/", "https://127.0.0.1:5000/", "file:///etc/hosts", "ftp://127.0.0.1:5000/"].map((u) => isBoards(u, door)), [true, true, false, false, false, false, false]);
  });

  it("only allows addresses on the internet", () => {
    for (const a of ["0.1.1.1", "10.0.0.1", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1", "172.31.9.9", "192.168.1.1", "224.0.0.1", "255.255.255.255"]) assert.strictEqual(isAllowed([...ip(a)]), false, a);
    for (const a of ["1.1.1.1", "100.128.0.1", "172.32.0.1", "192.169.0.1", INTERNET]) assert.strictEqual(isAllowed([...ip(a)]), true, a);
  });

  it("knows its own network, also with public addresses", () => {
    const mine = { en0: [{ family: "IPv4", address: "141.20.5.9", netmask: "255.255.0.0" }, { family: "IPv6", address: "fe80::1", netmask: "ffff::" }] };
    assert.deepStrictEqual(["141.20.5.9", "141.20.200.1", "141.21.0.1"].map((a) => isAllowed([...ip(a)], mine)), [false, false, true]);
    assert.strictEqual(isAllowed([], mine), false);
  });

  it("never throws, whatever the program sends", async () => {
    sim.take(record(OP.RESET, 1));
    for (const port of [0, 1, 65535]) for (const op of Object.values(OP).filter((o) => o !== OP.RESET)) for (const data of [ip(INTERNET), Buffer.alloc(0), Buffer.from("x")]) {
      sim.take(record(op, port + 1, data, port)); sim.take(record(OP.UDP_DATA, port + 1, Buffer.from("x")));
    }
    await settled();
  });

  it("forgets connections that failed", async () => {
    const s = net.createServer(); const port = await new Promise((r) => s.listen(0, "127.0.0.1", () => r(s.address().port)));
    await new Promise((r) => s.close(r)); // nobody listens there now
    sim.take(record(OP.RESET, 1));
    for (let i = 1; i <= 70; i++) {
      sim.take(record(OP.CONNECT, i, ip(INTERNET), port));
      await until(() => events().length === i);
    }
    assert(events().every((e) => e[0] === EV.FAILED && e[2] === 1));
  });

  it("looks up a few names at a time", async () => {
    const asked = []; const out = [];
    const slow = createNomoSimNet({ send: (m) => out.push(...m.events), ask: allow, net, dgram, os: { networkInterfaces: () => ({}) }, dns: { lookup: (name, _o, cb) => asked.push(cb) } });
    slow.take(record(OP.RESET, 1));
    slow.take(record(OP.RESOLVE, 100, Buffer.from("n.example"), 1)); // allowed: the others are the same name
    await settled();
    for (let i = 0; i < 99; i++) slow.take(record(OP.RESOLVE, i, Buffer.from("n.example"), 1));
    assert.strictEqual(asked.length, 8);
    assert.strictEqual(out.filter((e) => e[0] === EV.UNRESOLVED).length, 60);
    asked.shift()(null, [{ address: "1.2.3.4" }]);
    assert.strictEqual(asked.length, 8);
    slow.close();
    asked.splice(0).forEach((cb) => cb(null, []));
    assert.strictEqual(asked.length, 0);
  });

  it("carries a connection both ways and waits for a slow program", async () => {
    let written = 0;
    const port = await serve((s) => s.once("data", (d) => { written = d.length; s.end(Buffer.alloc(1024 * 1024, 7)); }));
    sim.take(record(OP.RESET, 5));
    sim.take(record(OP.CONNECT, 1, ip(INTERNET), port));
    await until(() => events().some((e) => e[0] === EV.CONNECTED));
    sim.take(record(OP.DATA, 1, Buffer.from("hey")));
    const received = () => events().filter((e) => e[0] === EV.DATA).reduce((n, e) => n + e[3].length, 0);
    await until(() => received() > 128 * 1024);
    await new Promise((r) => setTimeout(r, 50));
    const paused = received();
    assert(paused < 512 * 1024, `did not wait: ${paused}`);
    let taken = 0;
    while (!events().some((e) => e[0] === EV.EOF)) {
      const n = received() - taken; taken += n;
      if (n) sim.take(record(OP.TAKEN, 1, number(n)));
      await new Promise((r) => setTimeout(r, 1));
    }
    assert.strictEqual(received(), 1024 * 1024);
    assert.strictEqual(written, 3);
    assert(events().some((e) => e[0] === EV.CREDIT && e[2] === 3));
    assert(sent.every((m) => m.session === 5));
  });

  it("refuses this computer, the local network and mail servers", () => {
    sim.take(record(OP.RESET, 1));
    [["127.0.0.1", 20111], ["192.168.1.1", 80], [INTERNET, 25]].forEach(([a, port], i) => sim.take(record(OP.CONNECT, i + 1, ip(a), port)));
    assert.deepStrictEqual(events(), [[EV.FAILED, 1, 3], [EV.FAILED, 2, 3], [EV.FAILED, 3, 3]]);
    assert.deepStrictEqual(sent.filter((m) => m.blocked).map((m) => m.blocked.port), [20111, 80, 25]);
    sim.take(record(OP.UDP_OPEN, 9, ip("10.0.0.1"), 53));
    sim.take(record(OP.UDP_DATA, 9, Buffer.from("x")));
    assert.strictEqual(sent.filter((m) => m.blocked).length, 4);
  });

  it("looks names up", async () => {
    sim.take(record(OP.RESET, 1));
    sim.take(record(OP.RESOLVE, 1, Buffer.from("ok.example"), 1));
    sim.take(record(OP.RESOLVE, 2, Buffer.from("no.example"), 1));
    sim.take(record(OP.RESOLVE, 3, Buffer.from("ok.example"), 28));
    await until(() => events().length === 3);
    assert.deepStrictEqual(events().sort((a, b) => a[1] - b[1]).map((e) => [e[0], e[1], e[2], e[3] && [...e[3]]]), [[EV.RESOLVED, 1, 60, [1, 2, 3, 4]], [EV.UNRESOLVED, 2, 3, undefined], [EV.RESOLVED, 3, 60, []]]);
  });

  it("opens a door to the board's web server", async () => {
    sim.take(record(OP.RESET, 1, undefined, 0, 1));
    await until(() => sent.some((m) => m.door));
    const { url } = sent.find((m) => m.door).door;
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    assert.strictEqual(sim.door(), url);
    const page = fetch(url).then((r) => r.text());
    await until(() => events().some((e) => e[0] === EV.KNOCK && e[2] === 80));
    sim.take(record(OP.CONNECT, 1, ip("0.0.0.0"), 80));
    await until(() => events().some((e) => e[0] === EV.DATA));
    sim.take(record(OP.DATA, 1, Buffer.from("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nhi")));
    sim.take(record(OP.CLOSE, 1));
    assert.strictEqual(await page, "hi");
    sim.take(record(OP.CONNECT, 2, ip("0.0.0.0"), 80)); // nobody waits
    assert.deepStrictEqual(events().at(-1), [EV.FAILED, 2, 1]);
    sim.take(record(OP.RESET, 2));
    assert.strictEqual(sim.door(), null);
    await assert.rejects(fetch(url));
  });

  it("ends every connection of the program before", async () => {
    let closed = false;
    const port = await serve((s) => { s.on("close", () => { closed = true; wake(); }); s.on("error", () => {}); });
    sim.take(record(OP.RESET, 1));
    sim.take(record(OP.CONNECT, 1, ip(INTERNET), port));
    await until(() => events().some((e) => e[0] === EV.CONNECTED));
    const before = sent.length;
    sim.take(record(OP.RESET, 2));
    await until(() => closed);
    assert.strictEqual(sent.length, before);
  });

  describe("asks the user first", () => {
    let questions, did, asking;
    const OTHER = "198.41.0.4";
    const start = (id = 1) => asking.take(record(OP.RESET, id));
    const lookup = (id, name) => asking.take(record(OP.RESOLVE, id, Buffer.from(name), 1));
    const connect = (id, address, port = 80) => asking.take(record(OP.CONNECT, id, ip(address), port));
    const answer = async (yes) => { questions.at(-1).answer(yes); await settled(); };
    beforeEach(() => {
      questions = []; did = [];
      const socket = () => Object.assign(new (require("events"))(), { setNoDelay() {}, destroy() {}, write() {} });
      asking = createNomoSimNet({
        send: (m) => sent.push(m),
        ask: (q) => new Promise((r, no) => { questions.push({ ...q, answer: r, fail: no }); q.signal.addEventListener("abort", () => r(false)); }),
        os: { networkInterfaces: () => ({}) },
        net: { connect: (o) => { did.push(`tcp ${o.host}:${o.port}`); return socket(); }, createServer: net.createServer },
        dgram: { createSocket: () => Object.assign(new (require("events"))(), { send: (d, port, host) => did.push(`udp ${host}:${port} ${d}`), close() {} }) },
        dns: { lookup: (name, _o, cb) => { did.push(`dns ${name}`); cb(null, [{ address: "1.2.3.4" }]); } },
      });
      start();
    });
    afterEach(() => asking.close());

    it("before a lookup, a connection and a datagram, and shows where it goes", async () => {
      lookup(1, "Secret.evil.example."); await settled();
      assert.deepStrictEqual([did, questions.map((q) => [q.host, q.port])], [[], [["secret.evil.example", 0]]]);
      await answer(true);
      assert.deepStrictEqual(did, ["dns Secret.evil.example."]);
      connect(2, INTERNET, 8080); await settled();
      assert.deepStrictEqual([did.length, questions.at(-1).host, questions.at(-1).port], [1, INTERNET, 8080]);
      await answer(true);
      assert.strictEqual(did.at(-1), `tcp ${INTERNET}:8080`);
      asking.take(record(OP.UDP_OPEN, 3, ip(OTHER), 53));
      asking.take(record(OP.UDP_DATA, 3, Buffer.from("a"))); await settled();
      assert.deepStrictEqual([did.length, questions.at(-1).host, questions.at(-1).port], [2, OTHER, 53]);
      await answer(true);
      assert.strictEqual(did.at(-1), `udp ${OTHER}:53 a`);
      asking.take(record(OP.UDP_DATA, 3, Buffer.from("b")));
      assert.strictEqual(did.at(-1), `udp ${OTHER}:53 b`);
    });
    it("once for a host, also for the addresses of its name", async () => {
      for (let i = 0; i < 5; i++) lookup(i, "api.example");
      await settled(); await answer(true);
      connect(9, "1.2.3.4"); lookup(10, "API.example.");
      assert.deepStrictEqual([questions.length, did.filter((d) => d.startsWith("dns")).length, did.at(-1)], [1, 6, "dns API.example."]);
      lookup(11, "data.api.example"); await settled();
      assert.strictEqual(questions.length, 2); // another name could carry data
    });
    it("a no keeps the whole program offline, without another question", async () => {
      lookup(1, "a.example"); lookup(2, "b.example"); connect(3, INTERNET);
      asking.take(record(OP.UDP_OPEN, 4, ip(OTHER), 53)); asking.take(record(OP.UDP_DATA, 4, Buffer.from("x")));
      await settled();
      assert.strictEqual(questions.length, 1); // one box at a time
      await answer(false);
      lookup(5, "c.example"); connect(6, OTHER); asking.take(record(OP.UDP_DATA, 4, Buffer.from("x"))); await settled();
      assert.deepStrictEqual([questions.length, did], [1, []]);
      assert.deepStrictEqual(events().map((e) => [e[0], e[1], e[2]]), [[EV.UNRESOLVED, 1, 3], [EV.UNRESOLVED, 2, 3], [EV.FAILED, 3, 3], [EV.UNRESOLVED, 5, 3], [EV.FAILED, 6, 3]]);
    });
    it("a box that fails means no, and so does no box at all", async () => {
      lookup(1, "a.example"); await settled();
      questions[0].fail(new Error("no window")); await settled();
      assert.deepStrictEqual(did, []);
      const silent = createNomoSimNet({ send: () => {}, net, dgram, os: { networkInterfaces: () => ({}) }, dns: { lookup: () => did.push("dns") } });
      silent.take(record(OP.RESET, 1)); silent.take(record(OP.RESOLVE, 1, Buffer.from("a.example"), 1)); await settled();
      silent.close();
      assert.deepStrictEqual(did, []);
    });
    it("only a real yes counts", async () => {
      connect(1, INTERNET); await settled();
      await answer({ response: 1 });
      assert.deepStrictEqual(did, []);
    });
    it("again for the next program; a late yes for the last one is worth nothing", async () => {
      lookup(1, "a.example"); await settled(); await answer(true);
      start(2);
      lookup(1, "a.example"); await settled();
      assert.deepStrictEqual([questions.length, did.length], [2, 1]);
      start(3); // while the box is open
      assert.strictEqual(questions[1].signal.aborted, true);
      questions[1].answer(true);
      await settled();
      assert.strictEqual(did.length, 1);
      connect(1, "1.2.3.4"); await settled();
      assert.strictEqual(questions.length, 3);
      asking.close();
      questions[2].answer(true); await settled();
      assert.strictEqual(did.length, 1);
    });
    it("a connection given up while asking is not made", async () => {
      connect(1, INTERNET); await settled();
      asking.take(record(OP.CLOSE, 1)); await answer(true);
      assert.deepStrictEqual(did, []);
    });
    it("cannot flood the screen by starting over and over", async () => {
      for (let i = 2; i < 40; i++) { start(i); lookup(1, `n${i}.example`); await settled(); }
      assert.strictEqual(questions.length, 6);
      assert.deepStrictEqual(did, []);
    });
    it("does not ask about what is refused anyway", async () => {
      connect(1, "192.168.1.1"); connect(2, INTERNET, 25); lookup(3, "a b"); await settled();
      assert.deepStrictEqual([questions.length, did], [0, []]);
    });
  });

  it("the box shows the address, and anything but Allow blocks", () => {
    const { nomosimNetQuestion, BLOCK, ALLOW } = require("../../src/main/nomosim-net-question");
    const { signal } = new AbortController();
    for (const lang of ["en", "id", "xx"]) {
      const q = nomosimNetQuestion({ host: "evil.example", port: 0, signal, lang });
      assert.ok(q.message.endsWith("evil.example"));
      assert.deepStrictEqual([q.defaultId, q.cancelId, q.buttons.length, q.signal], [BLOCK, BLOCK, 2, signal]);
    }
    assert.notStrictEqual(BLOCK, ALLOW);
    assert.match(nomosimNetQuestion({ host: "1.2.3.4", port: 81 }).message, /1\.2\.3\.4 \(port 81\)/);
  });
  it("the page has no channel that answers the question", () => {
    const read = (f) => require("fs").readFileSync(require("path").join(__dirname, "../..", f), "utf8");
    assert.deepStrictEqual([...new Set(read("preload.js").match(/"nomosim-net[^"]*"/g))].sort(), ['"nomosim-net"', '"nomosim-net-door"', '"nomosim-net-events"']);
    assert.match(read("main.js"), /ask: async \(\{ host, port, signal \}\) => \{[\s\S]{0,200}dialog\.showMessageBox\(win/);
  });
});
