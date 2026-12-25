// The real network behind a simulated ESP32's Wi-Fi: every connection its program opens is a socket
// here. The records and events are described in nomo-sim src/worker/net-records.js.
//   createNomoSimNet({ send, ask, net, dgram, dns, os, closed }) -> { take(bytes), close(), door() -> url | null }
//     ask({ host, port, signal }) -> Promise<boolean>: asks the user (port 0: a name lookup); `signal` aborts
//       when the program ends
//     closed(): the connections, and the door, are gone (another program, or none)
//     send({ session, events } | { blocked: { host, port } } | { door: { port, url } })
// A project may come from anybody, so its program may only reach the internet: this computer and the
// networks it is in are refused (a real board on the school's Wi-Fi could reach them).
// And it reaches nothing, not even a name lookup, before the user allows that host: a program can carry
// files of this computer inside it. Allowed hosts are forgotten when the next program starts. One "no",
// and this program is not asked about again. Only `ask` can allow a host, never a message from the page.
// The other way round, the board's web server (port 80) gets a door on 127.0.0.1, for nomosim-page.js.
// Nothing a program sends may throw here: that would end the app.
const OP = { CONNECT: 1, DATA: 2, SHUTDOWN: 3, CLOSE: 4, UDP_OPEN: 5, UDP_DATA: 6, UDP_CLOSE: 7, RESOLVE: 8, TAKEN: 9, RESET: 10 };
const EV = { CONNECTED: 1, FAILED: 2, DATA: 3, EOF: 4, RESET: 5, CREDIT: 6, UDP_DATA: 7, RESOLVED: 8, UNRESOLVED: 9, KNOCK: 10 };
const REFUSED = 1, UNREACHABLE = 2, NOT_ALLOWED = 3;
const WINDOW = 256 * 1024;
const MAX_BEHIND = 128 * 1024; // bytes the program has not read yet, before a socket has to wait
const MAX_FLOWS = 64;
const MAX_WAITING = 32; // visitors at the door
const PATIENCE = 30000; // ms a visitor waits for the board
const MAX_LOOKUPS = 8, MAX_NAMES = 32; // name lookups at a time, and waiting: the app itself needs some too
const MAX_QUESTIONS = 6, MINUTE = 60000; // a minute, over all programs; more is refused without asking
const MAX_EARLY = 16; // datagrams kept while the user is asked
const MAIL_PORTS = new Set([25, 465, 587]); // no spam from classrooms
const WEB_PORT = 80;
const HOST_NAME = /^(?=.{1,253}$)[a-z0-9_-]{1,63}(\.[a-z0-9_-]{1,63})*\.?$/i;

const toNumber = (address) => address.reduce((n, byte) => n * 256 + byte, 0);

// `mine`: os.networkInterfaces(), for networks with public addresses
function isAllowed(address, mine = {}) {
  if (address.length !== 4) return false;
  const [a, b] = address;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b < 128) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b < 32) return false;
  if (a === 192 && b === 168) return false;
  return !Object.values(mine).flat().some((own) => {
    if (own.family !== "IPv4" && own.family !== 4) return false;
    const [ip, mask] = [own.address, own.netmask].map((text) => toNumber(text.split(".").map(Number)));
    return ((toNumber(address) & mask) >>> 0) === ((ip & mask) >>> 0);
  });
}

function readRecords(bytes) {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), list = [];
  for (let at = 0; at + 12 <= buffer.length; ) {
    const length = buffer.readUInt32LE(at + 8);
    list.push({ op: buffer[at], flags: buffer[at + 1], port: buffer.readUInt16LE(at + 2), id: buffer.readUInt32LE(at + 4), data: buffer.subarray(at + 12, at + 12 + length) });
    at += 12 + ((length + 3) & ~3);
  }
  return list;
}

const newConsent = () => ({ hosts: new Map(), refused: false, lookups: 0, ended: new AbortController() });

function createNomoSimNet({ send, ask = async () => false, net, dgram, dns, os, closed = () => {} }) {
  let session = null;
  let consent = newConsent(); // of this program. hosts: name or address -> true | callbacks waiting for the user
  let question = Promise.resolve(), asked = []; // one question at a time; when the last ones were
  let flows = new Map(); // id -> { socket, behind } | { udp }
  let server = null;
  let visitors = []; // sockets at the door, until the board takes them
  let names = [], lookups = 0; // waiting and running
  const reachable = (address, port) => port > 0 && !MAIL_PORTS.has(port) && flows.size < MAX_FLOWS && isAllowed(address, os.networkInterfaces());

  const emitter = () => {
    const mine = session;
    return (...event) => { if (mine === session) send({ session: mine, events: [event] }); };
  };

  // then(true) once the user allows this program to reach `host`, else then(false). At once if known.
  function permit(host, port, then) {
    const mine = consent, known = mine.hosts.get(host);
    if (known === true) return then(true);
    if (mine.refused) return then(false);
    if (known) return known.push(then);
    const waiting = [then];
    mine.hosts.set(host, waiting);
    question = question.then(async () => {
      const ok = await askUser(mine, host, port);
      if (mine !== consent) return; // another program runs now
      if (ok) mine.hosts.set(host, true); else mine.hosts.delete(host);
      for (const answer of waiting) try { answer(ok); } catch { /* e.g. a socket that just closed */ }
    });
  }
  async function askUser(mine, host, port) {
    const now = Date.now();
    asked = asked.filter((at) => now - at < MINUTE);
    if (mine !== consent || mine.refused || asked.length >= MAX_QUESTIONS) return false;
    asked.push(now);
    let ok = false;
    try { ok = (await ask({ host, port, signal: mine.ended.signal })) === true; } catch { /* no answer: no */ }
    if (!ok) mine.refused = true;
    return ok;
  }

  function attach(id, socket, emit) {
    const flow = { socket, behind: 0 };
    flows.set(id, flow);
    socket.on("data", (data) => {
      flow.behind += data.length;
      if (flow.behind > MAX_BEHIND) socket.pause();
      emit(EV.DATA, id, 0, new Uint8Array(data));
    });
    socket.on("end", () => emit(EV.EOF, id, 0));
    return flow;
  }

  function connect(id, port, address) {
    const emit = emitter(), host = address.join(".");
    if (host === "0.0.0.0") {
      const visitor = visitors.shift();
      if (!visitor || port !== WEB_PORT) return emit(EV.FAILED, id, REFUSED);
      visitor.removeAllListeners("error");
      visitor.setTimeout(0);
      visitor.on("error", () => { flows.delete(id); emit(EV.RESET, id, 0); });
      attach(id, visitor, emit);
      emit(EV.CONNECTED, id, WINDOW);
      return visitor.resume();
    }
    if (!reachable(address, port)) {
      send({ blocked: { host, port } });
      return emit(EV.FAILED, id, NOT_ALLOWED);
    }
    const place = {};
    flows.set(id, place);
    permit(host, port, (ok) => {
      if (flows.get(id) !== place) return; // the program gave up meanwhile
      flows.delete(id);
      if (ok) dial(id, port, host, emit); else emit(EV.FAILED, id, NOT_ALLOWED);
    });
  }
  function dial(id, port, host, emit) {
    let open = false;
    const socket = net.connect({ host, port, allowHalfOpen: true });
    socket.setNoDelay(true);
    attach(id, socket, emit);
    socket.on("connect", () => { open = true; emit(EV.CONNECTED, id, WINDOW); });
    socket.on("error", (e) => {
      flows.delete(id); // the program sends no CLOSE for a connection that failed
      if (open) emit(EV.RESET, id, 0);
      else emit(EV.FAILED, id, e.code === "ECONNREFUSED" ? REFUSED : UNREACHABLE);
    });
  }

  function openUdp(id, port, address) {
    const host = address.join(".");
    if (!reachable(address, port)) return send({ blocked: { host, port } });
    const emit = emitter(), udp = dgram.createSocket("udp4");
    const flow = { udp, host, port, early: [] };
    flows.set(id, flow);
    udp.on("message", (data, from) => { if (from.address === host && from.port === port) emit(EV.UDP_DATA, id, 0, new Uint8Array(data)); });
    udp.on("error", () => {});
    permit(host, port, (ok) => {
      if (flows.get(id) !== flow) return;
      if (!ok) { udp.close(); flows.delete(id); return; }
      const { early } = flow;
      flow.early = null;
      for (const data of early) udp.send(data, port, host);
    });
  }

  function resolve(id, type, name) {
    const emit = emitter();
    if (type !== 1) return emit(EV.RESOLVED, id, 60, new Uint8Array(0)); // the simulated network has no IPv6
    if (!HOST_NAME.test(name)) return emit(EV.UNRESOLVED, id, 3); // dns.lookup() throws at some of them
    const mine = consent;
    if (names.length + mine.lookups >= MAX_NAMES) return emit(EV.UNRESOLVED, id, 2);
    mine.lookups++;
    permit(name.toLowerCase().replace(/\.$/, ""), 0, (ok) => {
      mine.lookups--;
      if (ok) find(id, name, emit); else emit(EV.UNRESOLVED, id, 3);
    });
  }
  function find(id, name, emit) {
    const { hosts } = consent;
    names.push([name, (err, list) => {
      if (err) return emit(EV.UNRESOLVED, id, err.code === "ENOTFOUND" ? 3 : 2);
      // names of this network are none of the program's business
      const found = list.map((a) => a.address.split(".").map(Number)).filter((a) => isAllowed(a, os.networkInterfaces()));
      if (!found.length) return emit(EV.UNRESOLVED, id, 3);
      for (const a of found) if (!hosts.has(a.join("."))) hosts.set(a.join("."), true); // allowed by its name
      emit(EV.RESOLVED, id, 60, Uint8Array.from(found.flat()));
    }]);
    lookUp();
  }
  function lookUp() {
    while (lookups < MAX_LOOKUPS && names.length) {
      const [name, answer] = names.shift();
      lookups++;
      dns.lookup(name, { family: 4, all: true }, (err, list) => { lookups--; answer(err, list); lookUp(); });
    }
  }

  function openDoor() {
    const mine = session, emit = emitter();
    const listener = (server = net.createServer({ allowHalfOpen: true, pauseOnConnect: true }, (socket) => {
      if (mine !== session || visitors.length >= MAX_WAITING) return socket.destroy();
      visitors.push(socket);
      socket.on("error", () => { visitors = visitors.filter((v) => v !== socket); });
      socket.setTimeout(PATIENCE, () => { visitors = visitors.filter((v) => v !== socket); socket.destroy(); });
      emit(EV.KNOCK, 0, WEB_PORT);
    }));
    listener.on("error", () => {});
    listener.listen(0, "127.0.0.1", () => {
      if (mine === session) send({ door: { port: WEB_PORT, url: `http://127.0.0.1:${listener.address().port}/` } });
    });
  }

  function close() {
    session = null;
    consent.ended.abort(); // closes the question
    consent = newConsent();
    for (const { socket, udp } of flows.values()) { if (socket) socket.destroy(); else if (udp) udp.close(); }
    for (const v of visitors) v.destroy();
    if (server) server.close();
    flows = new Map(); visitors = []; names = []; server = null;
    closed();
  }

  function take(bytes) {
    for (const record of readRecords(bytes)) try { obey(record); } catch { /* e.g. a socket that just closed */ }
  }
  function obey({ op, flags, port, id, data }) {
    if (op === OP.RESET) { close(); session = id; if (flags & 1) openDoor(); return; }
    if (session === null) return;
    const flow = flows.get(id);
    switch (op) {
      case OP.CONNECT: connect(id, port, [...data]); break;
      case OP.RESOLVE: resolve(id, port, data.toString("utf8")); break;
      case OP.UDP_OPEN: openUdp(id, port, [...data]); break;
      case OP.DATA: {
        const emit = emitter();
        if (flow && flow.socket) flow.socket.write(Buffer.from(data), () => emit(EV.CREDIT, id, data.length));
        break;
      }
      case OP.UDP_DATA:
        if (!flow || !flow.udp) break;
        if (!flow.early) flow.udp.send(Buffer.from(data), flow.port, flow.host);
        else if (flow.early.length < MAX_EARLY) flow.early.push(Buffer.from(data));
        break;
      case OP.TAKEN:
        if (!flow || !flow.socket) break;
        flow.behind -= data.readUInt32LE(0);
        if (flow.behind <= MAX_BEHIND) flow.socket.resume();
        break;
      case OP.SHUTDOWN: if (flow && flow.socket) flow.socket.end(); break;
      case OP.CLOSE:
        if (flow && flow.socket) { if (flags & 1) flow.socket.destroy(); else { flow.socket.end(); flow.socket.resume(); setTimeout(() => flow.socket.destroy(), 5000).unref(); } }
        flows.delete(id);
        break;
      case OP.UDP_CLOSE: if (flow && flow.udp) flow.udp.close(); flows.delete(id); break;
    }
  }

  const door = () => (server && server.listening ? `http://127.0.0.1:${server.address().port}/` : null);

  return { take, close, door };
}

module.exports = { createNomoSimNet, isAllowed, OP, EV };
