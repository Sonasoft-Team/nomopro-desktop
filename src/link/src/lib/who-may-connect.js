// Who may use this server when nothing stricter is in place: scripts/run-link-dev.js, and apps that are older
// than this link bundle. The app itself replaces this check (src/main/who-may-connect.js), because
// "file://" is also any HTML file somebody saved and "null" any sandboxed frame.
//   mayConnect(pathname, headers) -> boolean
const DEV_SERVERS = new Set(
  [8601, 5173, 5174].flatMap((port) => [`http://127.0.0.1:${port}`, `http://localhost:${port}`]),
);
// The IDE on the website reaches a board through this app, but gets no C++ session.
const WEBSITE = new Set(["https://nomo-kit.com", "https://www.nomo-kit.com"]);
const FOR_WEBSITE = new Set(["/openblock/serialport", "/openblock/ble"]);

function mayConnect(pathname, { origin }) {
  if (!origin) return true; // not a browser: a program on this computer can do all of this by itself
  if (origin === "null" || origin.startsWith("file:") || DEV_SERVERS.has(origin)) return true;
  return WEBSITE.has(origin) && FOR_WEBSITE.has(pathname);
}

module.exports = { mayConnect };
