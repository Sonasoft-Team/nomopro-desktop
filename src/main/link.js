const path = require("path");
const { randomBytes } = require("crypto");
const OpenBlockLink = require("../link/src");
const logger = require("./logger");
const { getAppDataPath } = require("./appdata");

// As in src/link/src/lib/who-may-connect.js. Not required from there: src/link is updated on its own.
const KEY_HEADER = "x-nomokit-key";

// Shows the link server which connections come from the app's own pages: files of the app in the main
// window, also in its frames, but not a frame of a website or a sandboxed one.
function addKey(win, port, key) {
  const { id, session } = win.webContents;
  session.webRequest.onBeforeSendHeaders({ urls: [`ws://127.0.0.1:${port}/*`] }, (details, answer) => {
    const ours = details.webContentsId === id && details.frame && details.frame.origin === "file://";
    answer({ requestHeaders: ours ? { ...details.requestHeaders, [KEY_HEADER]: key } : details.requestHeaders });
  });
}

function startLink({ win, userDataPath, toolsPath } = {}) {
  const resolvedToolsPath = toolsPath || path.join(__dirname, "../link/tools");
  const resolvedUserDataPath = userDataPath || getAppDataPath("link-data");

  // Arduino tools update dihapus dari auto-startup.
  // User bisa trigger manual via menu: Tools > Arduino Board > Install/Uninstall Board.

  const key = randomBytes(32).toString("hex");
  const link = new OpenBlockLink(resolvedUserDataPath, resolvedToolsPath, key);
  if (win) addKey(win, link._port, key);
  // Bridge link-server lifecycle to the file log (the link modules use
  // console.*, which never reaches nomopro.log).
  link.on("ready", () =>
    logger.info(`Link server ready on 127.0.0.1:${link._port}`),
  );
  link.on("port-in-use", () =>
    logger.warn("Link server port in use; retrying"),
  );
  link.on("error", (info) => logger.error("Link server error: " + info));
  link.on("connection", (c) =>
    logger.info(`Link connection ${c.pathname} origin=${c.origin}`),
  );
  link.on("refused", (c) =>
    logger.warn(`Link connection refused ${c.pathname} origin=${c.origin}`),
  );
  link.listen();
  logger.info(
    `Link server started (module) toolsPath=${resolvedToolsPath} userDataPath=${resolvedUserDataPath}`,
  );
  return link;
}

module.exports = { startLink };
