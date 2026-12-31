// Which frame may use the bridges that run Python (or pip) on this computer.
// Only the IDE itself needs them: the top frame of <app>/src/gui/index.html, or of the GUI dev server
// when unpackaged. The embedded Jr, ML and C++ pages do not (ML asks the IDE through postMessage),
// and Nomo Sim, which takes over the window, does not either.
// preload.js hides the bridges from every other frame; main refuses calls from them.
const path = require("path");
const { fileURLToPath } = require("url");

const DEV_GUI = "http://127.0.0.1:8601"; // main.js LINK_URL
const DEV_FLAG = "--nomokit-dev-gui"; // tells preload.js (process.argv) that the app is unpackaged

const samePath = (a, b) => {
  const [x, y] = [path.normalize(a), path.normalize(b)];
  return process.platform === "win32" ? x.toLowerCase() === y.toLowerCase() : x === y;
};

function isIdeUrl(url, { appRoot, dev = false }) {
  try {
    const u = new URL(url);
    if (u.protocol === "file:") {
      u.search = "";
      u.hash = "";
      return samePath(fileURLToPath(u), path.join(appRoot, "src", "gui", "index.html"));
    }
    return dev && u.origin === DEV_GUI && (u.pathname === "/" || u.pathname === "/index.html");
  } catch (_) {
    return false;
  }
}

// `event`: an ipcMain event. senderFrame is null once the frame has navigated away.
function isIdeSender(event, options) {
  const frame = event && event.senderFrame;
  return !!frame && !!event.sender && frame === event.sender.mainFrame && isIdeUrl(frame.url, options);
}

/** ipcMain, but every handler refuses callers other than the IDE's top frame. */
function ideOnly(ipcMain, options) {
  const allowed = (event, channel) => {
    if (isIdeSender(event, options())) return true;
    require("./logger").warn(`IPC ${channel} refused: not the IDE page`);
    return false;
  };
  return {
    handle: (channel, fn) =>
      ipcMain.handle(channel, (event, ...args) => {
        if (!allowed(event, channel)) throw new Error("not allowed from this page");
        return fn(event, ...args);
      }),
    on: (channel, fn) =>
      ipcMain.on(channel, (event, ...args) => {
        if (allowed(event, channel)) return fn(event, ...args);
        event.returnValue = null; // a sendSync caller would wait forever
      }),
  };
}

/** The guarded ipcMain of the running app. */
function ideIpcMain() {
  const { app, ipcMain } = require("electron");
  return ideOnly(ipcMain, () => ({ appRoot: path.join(__dirname, "..", ".."), dev: !app.isPackaged }));
}

module.exports = { isIdeUrl, isIdeSender, ideOnly, ideIpcMain, DEV_FLAG };
