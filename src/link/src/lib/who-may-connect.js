// Who may use this server: it compiles, uploads and reads files, and any web page in any browser on this
// computer can try to open a WebSocket to 127.0.0.1.
//   mayConnect(pathname, headers, key) -> boolean
// `key`: a secret the app adds (KEY_HEADER) to the connections of its own pages (src/main/link.js). A page
// cannot set headers on a WebSocket. Its origin alone proves nothing: "file://" is any HTML file somebody
// saved, "null" any sandboxed frame. Without a key (scripts/run-link-dev.js, or an app older than this
// link bundle) those two are still let in.
const { timingSafeEqual } = require("crypto");

const KEY_HEADER = "x-nomokit-key";
const DEV_SERVERS = new Set(
  [8601, 5173, 5174].flatMap((port) => [`http://127.0.0.1:${port}`, `http://localhost:${port}`]),
);
// The IDE on the website reaches a board through this app, but gets no C++ session.
const WEBSITE = new Set(["https://nomo-kit.com", "https://www.nomo-kit.com"]);
const FOR_WEBSITE = new Set(["/openblock/serialport", "/openblock/ble"]);

const same = (a, b) => {
  const [x, y] = [Buffer.from(String(a)), Buffer.from(String(b))];
  return x.length === y.length && timingSafeEqual(x, y);
};

function mayConnect(pathname, headers, key) {
  const { origin } = headers;
  if (!origin) return true; // not a browser: a program on this computer can do all of this by itself
  if (key && headers[KEY_HEADER] !== undefined) return same(headers[KEY_HEADER], key);
  if (DEV_SERVERS.has(origin)) return true;
  if (WEBSITE.has(origin)) return FOR_WEBSITE.has(pathname);
  return !key && (origin === "null" || origin.startsWith("file:"));
}

module.exports = { mayConnect, KEY_HEADER };
