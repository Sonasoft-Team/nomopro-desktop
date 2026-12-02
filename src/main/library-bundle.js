// Install the Arduino library bundle that nomo-kit.com serves (/api/check-update → { version, url })
// into the folder arduino-cli compiles against (src/link/tools/Arduino/libraries, see
// src/link/src/upload/arduino.js `--libraries`). Plain Node, no Electron: used at runtime by
// src/main/sync.js and at build time by scripts/fetch-libraries.js, so installers ship the
// libraries instead of depending on a first-run download.
//
// The installed version is recorded inside the libraries folder itself (MARKER), so it always
// describes the files that are actually there — including after a reinstall replaces them.
const fs = require("fs");
const path = require("path");
const axios = require("axios");
const extract = require("extract-zip");
const Downloader = require("nodejs-file-downloader");

const CHECK_URL = "https://nomo-kit.com/api/check-update";
const MARKER = "nomokit-library-version.json"; // no leading dot: packagers may drop dotfiles

async function fetchLatestInfo() {
  const { data } = await axios.get(CHECK_URL, { timeout: 30000 });
  if (!data || !data.version || !data.url) {
    throw new Error("check-update returned no version/url");
  }
  return { version: data.version, url: data.url };
}

function readInstalledVersion(librariesDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(librariesDir, MARKER), "utf8"))
      .version;
  } catch (_) {
    return null;
  }
}

function hasLibraries(librariesDir) {
  try {
    return fs
      .readdirSync(librariesDir, { withFileTypes: true })
      .some((e) => e.isDirectory());
  } catch (_) {
    return false;
  }
}

/**
 * Download the bundle and swap it in for librariesDir.
 * @returns {Promise<boolean>} false when the download did not complete (nothing changed)
 */
async function installLibraryBundle({ version, url, librariesDir, tempDir, log }) {
  log = log || (() => {});
  fs.rmSync(tempDir, { recursive: true, force: true });
  fs.mkdirSync(tempDir, { recursive: true });
  try {
    log("Downloading libraries " + version + " from " + url);
    const downloader = new Downloader({ url, directory: tempDir });
    const { filePath, downloadStatus } = await downloader.download();
    if (downloadStatus !== "COMPLETE") return false;

    // Stage extraction away from librariesDir
    const stageDir = path.join(tempDir, "stage");
    fs.mkdirSync(stageDir, { recursive: true });
    await extract(filePath, { dir: stageDir });

    // The bundle is a zip of zips (one per library) plus a "<version>.zip" marker.
    const versionZip = version + ".zip";
    for (const name of fs.readdirSync(stageDir)) {
      if (!name.endsWith(".zip")) continue;
      const p = path.join(stageDir, name);
      if (name !== versionZip) await extract(p, { dir: stageDir });
      fs.unlinkSync(p);
    }
    if (!hasLibraries(stageDir)) {
      throw new Error("library bundle " + version + " contained no libraries");
    }
    fs.writeFileSync(path.join(stageDir, MARKER), JSON.stringify({ version }));

    // Swap: rename old out, move new in, then delete old
    fs.mkdirSync(path.dirname(librariesDir), { recursive: true });
    const oldDir = path.join(tempDir, "old-libraries");
    if (fs.existsSync(librariesDir)) fs.renameSync(librariesDir, oldDir);
    try {
      fs.renameSync(stageDir, librariesDir);
    } catch (e) {
      if (fs.existsSync(oldDir)) fs.renameSync(oldDir, librariesDir);
      throw e;
    }
    return true;
  } finally {
    try {
      fs.rmSync(tempDir, {
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 500,
      });
    } catch (e) {
      log("temp cleanup failed: " + e.message);
    }
  }
}

module.exports = {
  MARKER,
  fetchLatestInfo,
  readInstalledVersion,
  hasLibraries,
  installLibraryBundle,
};
