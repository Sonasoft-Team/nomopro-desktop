// Who may use the local link server: it compiles, uploads and reads files, and any web page in any browser
// on this computer can try to open a WebSocket to 127.0.0.1.
// The app decides this, not src/link: that folder can be replaced by an in-app update, and older bundles
// let in every "file://" and "null" page.
const { timingSafeEqual, randomBytes } = require("crypto");
const path = require("path");
const { fileURLToPath } = require("url");

// A secret the app adds to the connections of its own pages. A page cannot set headers on a WebSocket.
// Its origin alone proves nothing: "file://" is any HTML file somebody saved, "null" any sandboxed frame.
const KEY_HEADER = "x-nomokit-key";
// Unpackaged only: the GUI, Nomo C++ and Nomo Sim dev servers.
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

function mayConnect(pathname, headers, { key, dev = false }) {
  if (!key) throw new Error("mayConnect needs the app's key");
  const { origin } = headers;
  if (!origin) return true; // not a browser: a program on this computer can do all of this by itself
  if (headers[KEY_HEADER] !== undefined) return same(headers[KEY_HEADER], key);
  if (dev && DEV_SERVERS.has(origin)) return true;
  return WEBSITE.has(origin) && FOR_WEBSITE.has(pathname);
}

// A page that belongs to the app: a file inside its folder, not one saved elsewhere on the disk.
function isAppFile(url, appRoot) {
  try {
    const rel = path.relative(appRoot, fileURLToPath(url));
    return rel !== "" && rel.split(path.sep)[0] !== ".." && !path.isAbsolute(rel);
  } catch (_) {
    return false;
  }
}

// Checks every connection before it gets a session. Throws if it can't: no link server is better than an
// open one.
function guardLink(link, { dev = false } = {}) {
  const key = randomBytes(32).toString("hex");
  const options = link._socketServer.options;
  if (!options || !("verifyClient" in options)) throw new Error("cannot guard the link server");
  options.verifyClient = ({ req }) => {
    const pathname = String(req.url).split("?")[0];
    const allowed = mayConnect(pathname, req.headers, { key, dev });
    if (!allowed) link.emit("refused", { pathname, origin: req.headers.origin });
    return allowed;
  };
  return key;
}

// Adds the key to connections from the app's own pages: files of the app in the main window, also in its
// frames, but not a website's frame or a sandboxed one.
function addKey(webContents, { port, key, appRoot }) {
  const { id, session } = webContents;
  session.webRequest.onBeforeSendHeaders({ urls: [`ws://127.0.0.1:${port}/*`] }, (details, answer) => {
    const { frame, requestHeaders } = details;
    const ours =
      details.webContentsId === id && !!frame && frame.origin === "file://" && isAppFile(frame.url, appRoot);
    answer({ requestHeaders: ours ? { ...requestHeaders, [KEY_HEADER]: key } : requestHeaders });
  });
}

module.exports = { mayConnect, isAppFile, guardLink, addKey, KEY_HEADER };
