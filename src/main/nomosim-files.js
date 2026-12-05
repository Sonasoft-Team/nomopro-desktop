// Nomo Sim project files (.nomosim). Pure helpers: the Electron dialogs and IPC live in main.js,
// and the fs module is injected so these can be tested with an in-memory fs.
const EXT = ".nomosim";
const MAX_BYTES = 1048576; // 1 MB

function errMsg(e) {
  return (e && e.message) || String(e);
}

// -> { path, text } | { error }
function readProject(filePath, fs) {
  if (typeof filePath !== "string" || !filePath.toLowerCase().endsWith(EXT)) {
    return { error: "Not a Nomo Sim project file (.nomosim)." };
  }
  try {
    if (fs.statSync(filePath).size > MAX_BYTES) {
      return { error: "This file is too large to be a Nomo Sim project (max 1 MB)." };
    }
    return { path: filePath, text: fs.readFileSync(filePath, "utf8") };
  } catch (e) {
    return { error: "Could not read the file: " + errMsg(e) };
  }
}

// Writes to <path>.tmp then renames, so a failed write never leaves a partial project behind.
// -> { path } | { error }
function writeProject(filePath, text, fs) {
  if (typeof filePath !== "string" || !filePath) return { error: "No file path." };
  if (typeof text !== "string") return { error: "Nothing to save." };
  if (Buffer.byteLength(text, "utf8") > MAX_BYTES) {
    return { error: "The project is too large to save (max 1 MB)." };
  }
  const target = filePath.toLowerCase().endsWith(EXT) ? filePath : filePath + EXT;
  const tmp = target + ".tmp";
  try {
    fs.writeFileSync(tmp, text, "utf8");
    fs.renameSync(tmp, target);
    return { path: target };
  } catch (e) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch (_) {}
    return { error: "Could not save the file: " + errMsg(e) };
  }
}

function isAllowedSavePath(filePath, allowed) {
  return typeof filePath === "string" && allowed.has(filePath);
}

// IPC from a subframe has the same WebContents as the main frame, and the preload runs in every
// iframe, so also require that the call came from the top-level frame.
function isMainFrameSender(event, win) {
  return !!(
    win &&
    !win.isDestroyed() &&
    event &&
    event.sender === win.webContents &&
    event.senderFrame &&
    event.senderFrame === win.webContents.mainFrame
  );
}

module.exports = { isMainFrameSender, EXT, MAX_BYTES, readProject, writeProject, isAllowedSavePath };
