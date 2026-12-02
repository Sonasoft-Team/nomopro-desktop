const fs = require("fs");
const path = require("path");
const axios = require("axios");
const extract = require("extract-zip");
const Downloader = require("nodejs-file-downloader");
const logger = require("./logger");
const libraryBundle = require("./library-bundle");
const {
  getAppDataPath,
  getLocalLibJsonPath,
  getLibraryVersionPath,
} = require("./appdata");

async function syncLibrary(appRoot) {
  logger.info("Syncing library");
  try {
    // local (user-added) stays in AppData, survives reinstall
    const localDir = getAppDataPath("local");
    // server libraries go where arduino-cli reads them (arduino.js `--libraries`)
    const librariesDir = path.join(appRoot, "src/link/tools/Arduino/libraries");
    // legacy version record in AppData; the marker inside librariesDir wins
    const versionPath = getLibraryVersionPath();

    // Installers ship the bundle (scripts/fetch-libraries.js) with a version marker.
    // Installs from before that only have the AppData record.
    let installed = libraryBundle.readInstalledVersion(librariesDir);
    if (!installed) {
      try {
        installed = JSON.parse(fs.readFileSync(versionPath, "utf8")).version;
      } catch (_) {
        installed = null;
      }
    }
    const libExists = libraryBundle.hasLibraries(librariesDir);

    const latest = await libraryBundle.fetchLatestInfo();
    let replaced = false;
    if (latest.version !== installed || !libExists) {
      const ok = await libraryBundle.installLibraryBundle({
        version: latest.version,
        url: latest.url,
        librariesDir,
        tempDir: path.join(appRoot, "src/link/tools/temp"),
        log: (m) => logger.info("syncLibrary: " + m),
      });
      if (!ok) {
        logger.warn("syncLibrary: download did not complete, keeping " + installed);
        return;
      }
      fs.writeFileSync(versionPath, JSON.stringify({ version: latest.version }));
      logger.info("syncLibrary: installed libraries " + latest.version);
      replaced = true;
    }

    // Local (user-added) libraries override the bundle. After a new bundle copy them all;
    // otherwise add any missing (an installer that replaced the folder dropped them).
    if (fs.existsSync(localDir)) {
      for (const file of fs.readdirSync(localDir)) {
        const dest = path.join(librariesDir, file);
        if (replaced || !fs.existsSync(dest)) {
          fs.cpSync(path.join(localDir, file), dest, { recursive: true });
        }
      }
    }
  } catch (error) {
    logger.error("syncLibrary error: " + error.message);
  }
}

async function _syncResource(
  win,
  appRoot,
  windowUpdate,
  { logLabel, versionField, urlField, targetDir, zipName },
) {
  logger.info("Syncing " + logLabel);
  try {
    const version = JSON.parse(
      fs.readFileSync(path.join(appRoot, "src/version.json"), "utf8"),
    );
    // Send this app's version so the server only offers a GUI this app can run (min_app in
    // nomokit's bundles.lock.json). Apps before 4.0.4 sent nothing and keep getting the old GUI.
    const { app: electronApp } = require("electron");
    const response = await axios.get(
      "https://nomo-kit.com/api/check-update-dektop",
      { params: { app: electronApp.getVersion() } },
    );
    const data = response.data;
    if (data[versionField] !== version[versionField]) {
      const { dialog } = require("electron");
      try {
        const res = await dialog.showMessageBox({
          type: "question",
          title: "Update",
          message:
            "Update available for " + logLabel + ", do you want to update now?",
          buttons: ["Yes", "No"],
        });
        if (res.response === 0) {
          if (win && !win.isDestroyed()) {
            win.loadFile(path.join(appRoot, "/src/update/index.html"));
          }
          const downloader = new Downloader({
            url: data[urlField],
            directory: path.join(appRoot, "src/update"),
            onProgress: function (percentage) {
              if (win && win.webContents && !win.isDestroyed())
                win.webContents.send("download-progress", percentage);
            },
          });
          const { filePath, downloadStatus } = await downloader.download();
          if (downloadStatus === "COMPLETE") {
            const targetPath = path.join(appRoot, targetDir);
            if (fs.existsSync(targetPath)) {
              fs.rmSync(targetPath, { recursive: true, force: true });
            }
            await extract(filePath, { dir: targetPath });
            // The Pro GUI opens Jr from <app>/nomokitjr (not src/gui/nomokitjr), so a GUI update
            // must refresh that copy too, or Jr inside the app never changes after an OTA update.
            if (versionField === "gui") {
              const nestedJr = path.join(targetPath, "nomokitjr");
              const rootJr = path.join(appRoot, "nomokitjr");
              if (fs.existsSync(path.join(nestedJr, "index.html"))) {
                try {
                  fs.rmSync(rootJr, { recursive: true, force: true });
                  fs.cpSync(nestedJr, rootJr, { recursive: true });
                } catch (e) {
                  logger.warn("Failed to refresh nomokitjr after GUI update: " + e.message);
                }
              }
            }
            fs.writeFileSync(
              path.join(appRoot, "src/version.json"),
              JSON.stringify(data),
            );
            // Cleanup downloaded zip
            try {
              if (
                fs.existsSync(filePath) &&
                path.basename(filePath) === zipName
              ) {
                fs.unlinkSync(filePath);
              }
            } catch (e) {
              logger.warn("Failed to clean up update zip: " + e.message);
            }
            const { app } = require("electron");
            // app.exit() bypasses the "before-quit" event, so it won't run
            // main.js's persistent-Python-session cleanup sweep -- sweep
            // explicitly here first to avoid orphaning a running training
            // session across this relaunch.
            try {
              require(path.join(
                appRoot,
                "main.js",
              )).killAllPersistentPythonSessions();
            } catch (e) {
              logger.warn(
                "Failed to sweep persistent python sessions before relaunch: " +
                  e.message,
              );
            }
            app.relaunch();
            app.exit();
          }
        }
      } catch (dialogErr) {
        logger.error("sync dialog error: " + dialogErr.message);
      }
    }
  } catch (error) {
    logger.error("sync " + logLabel + " error: " + error.message);
  }
}

function syncGui(win, appRoot, windowUpdate) {
  return _syncResource(win, appRoot, windowUpdate, {
    logLabel: "Gui",
    versionField: "gui",
    urlField: "gui_url",
    targetDir: "src/gui",
    zipName: "gui.zip",
  });
}

function syncLink(win, appRoot, windowUpdate) {
  return _syncResource(win, appRoot, windowUpdate, {
    logLabel: "Link",
    versionField: "link",
    urlField: "link_url",
    targetDir: "src/link",
    zipName: "link.zip",
  });
}

module.exports = { syncLibrary, syncGui, syncLink };
