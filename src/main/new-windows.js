// window.open() and target="_blank" in the main window. Links go to the system browser. The only window
// a page may open is an empty one, which the machine learning extension writes its upload form into
// (openblock-vm extensions/scratch3_ml); it gets no preload and cannot go anywhere.
// The login pop-up is not involved: the main process opens it (auth-window.js).
function newWindowAction(url) {
  if (!url || url === "about:blank") return "empty";
  try {
    return ["http:", "https:"].includes(new URL(url).protocol) ? "browser" : "deny";
  } catch (_) {
    return "deny";
  }
}

function guardNewWindows(webContents, shell) {
  webContents.setWindowOpenHandler(({ url }) => {
    const action = newWindowAction(url);
    if (action === "empty") {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          webPreferences: { preload: undefined, nodeIntegration: false, contextIsolation: true },
        },
      };
    }
    if (action === "browser") Promise.resolve(shell.openExternal(url)).catch(() => {});
    return { action: "deny" };
  });
  webContents.on("did-create-window", (child) => {
    const wc = child.webContents;
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("will-navigate", (event) => event.preventDefault());
    wc.on("will-redirect", (event) => event.preventDefault());
  });
}

module.exports = { newWindowAction, guardNewWindows };
