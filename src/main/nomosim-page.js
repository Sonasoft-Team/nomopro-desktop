// The window that shows the web page of a simulated board (nomosim-net.js door()).
// The program that writes the page may come from anybody, and the page runs on 127.0.0.1, so it gets a
// window that can talk to that board and to nothing else: not to the services of this app, not to the
// internet, and without anybody's cookies or permissions.
//   createNomoSimPage({ BrowserWindow, session }) -> { open(url), close() }
const isBoards = (url, door) => {
  if (/^(data|blob|about):/.test(url)) return true;
  try {
    const { protocol, host } = new URL(url);
    return /^(http|ws):$/.test(protocol) && host === new URL(door).host;
  } catch { return false; }
};

function createNomoSimPage({ BrowserWindow, session }) {
  let win = null, count = 0;

  function close() {
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
  }
  function open(url) {
    close();
    const own = session.fromPartition(`nomosim-page-${++count}`, { cache: false }); // in memory only
    own.webRequest.onBeforeRequest((details, answer) => answer({ cancel: !isBoards(details.url, url) }));
    own.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
    own.setPermissionCheckHandler(() => false);
    own.on("will-download", (event) => event.preventDefault());
    win = new BrowserWindow({
      width: 480, height: 640, autoHideMenuBar: true, title: url,
      webPreferences: { session: own, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    const { webContents } = win;
    webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    webContents.on("will-prevent-unload", (event) => event.preventDefault()); // the page may not keep it open
    win.loadURL(url).catch(() => {}); // a slow or silent board shows an empty page
    return win;
  }
  return { open, close };
}

module.exports = { createNomoSimPage, isBoards };
