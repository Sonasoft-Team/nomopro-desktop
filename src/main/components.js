// Tools → "Check Upload Components": check (and re-download) what compiling and uploading needs
// besides the app code itself, all of which can go missing on an installed app:
//   - firmware:  realtime/MicroPython images in src/link/firmwares (a link update replaces
//                src/link). Checked against firmware-manifest.json, re-downloaded from this repo
//                at the app's tag.
//   - libraries: the Arduino library bundle (sync.js updateLibraries, from nomo-kit.com).
//   - avrCore:   arduino:avr + its tools in the Arduino data dir, restored from the installer's
//                bundled copy (appdata.js extractBundledAvrCore), no download needed.
//   - arduinoCli: the arduino-cli binary; only a reinstall brings it back.
// Repairs report through the same EventEmitter protocol as arduino-updater.js
// (start / progress {message} / complete / error {message}) for arduino-update-window.js.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const axios = require("axios");
const libraryBundle = require("./library-bundle");
const { updateLibraries, installedLibraryVersion } = require("./sync");
const { avrCoreStatus, extractBundledAvrCore } = require("./appdata");

const REPO_RAW = "https://raw.githubusercontent.com/Sonasoft-Team/nomopro-desktop";
const MANIFEST = require("./firmware-manifest.json");

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function firmwareDir(appRoot) {
  return path.join(appRoot, "src/link/firmwares");
}

/** Manifest entries whose file is missing or differs. */
function badFirmware(appRoot) {
  const dir = firmwareDir(appRoot);
  return MANIFEST.files.filter((f) => {
    const p = path.join(dir, f.path);
    try {
      if (fs.statSync(p).size !== f.size) return true;
      return sha256(fs.readFileSync(p)) !== f.sha256;
    } catch (_) {
      return true;
    }
  });
}

function arduinoCliPath(appRoot) {
  return path.join(
    appRoot,
    "src/link/tools/Arduino",
    process.platform === "win32" ? "arduino-cli.exe" : "arduino-cli",
  );
}

/**
 * @returns {Promise<Array<{id: string, label: string, ok: boolean, detail: string, canRepair: boolean}>>}
 */
async function checkComponents({ appRoot }) {
  const results = [];

  const bad = badFirmware(appRoot);
  results.push({
    id: "firmware",
    label: "Firmware (realtime / MicroPython)",
    ok: bad.length === 0,
    detail:
      bad.length === 0
        ? `${MANIFEST.files.length} file lengkap`
        : `${bad.length} dari ${MANIFEST.files.length} file hilang/rusak: ` +
          bad.map((f) => path.basename(f.path)).join(", "),
    canRepair: true,
  });

  const librariesDir = path.join(appRoot, "src/link/tools/Arduino/libraries");
  const hasLibs = libraryBundle.hasLibraries(librariesDir);
  const installed = installedLibraryVersion(appRoot);
  let latest = null;
  try {
    latest = (await libraryBundle.fetchLatestInfo()).version;
  } catch (_) {
    // offline: judge by what is there
  }
  let libDetail;
  if (!hasLibs) libDetail = "belum terpasang";
  else if (!latest)
    libDetail = `terpasang (${installed || "versi tidak diketahui"}), server tidak bisa dihubungi`;
  else if (installed !== latest)
    libDetail = `versi ${installed || "tidak diketahui"}, terbaru ${latest}`;
  else libDetail = `versi ${installed}`;
  results.push({
    id: "libraries",
    label: "Library Arduino",
    ok: hasLibs && (!latest || installed === latest),
    detail: libDetail,
    canRepair: true,
  });

  const avr = avrCoreStatus(appRoot);
  let avrDetail;
  if (avr.ok) avrDetail = `arduino:avr ${avr.installed.join(",")}`;
  else if (!avr.hasBundle) avrDetail = "arduino:avr tidak terpasang";
  else if (avr.bundled.join(",") !== avr.installed.join(","))
    avrDetail = `terpasang ${avr.installed.join(",") || "tidak ada"}, seharusnya ${avr.bundled.join(",")}`;
  else avrDetail = "tools kurang: " + avr.missingTools.join(", ");
  results.push({
    id: "avrCore",
    label: "Board Arduino AVR (Uno/Nano/Mega)",
    ok: avr.ok,
    detail: avrDetail,
    canRepair: avr.hasBundle,
  });

  const cliOk = fs.existsSync(arduinoCliPath(appRoot));
  results.push({
    id: "arduinoCli",
    label: "Arduino CLI",
    ok: cliOk,
    detail: cliOk ? "ada" : "tidak ada — install ulang Nomokit",
    canRepair: false,
  });

  return results;
}

async function repairFirmware({ appRoot, appVersion, force, log }) {
  const files = force ? MANIFEST.files : badFirmware(appRoot);
  const dir = firmwareDir(appRoot);
  for (const f of files) {
    const url = `${REPO_RAW}/v${appVersion}/src/link/firmwares/${f.path}`;
    log("Mengunduh " + f.path + " ...");
    const res = await axios.get(url, {
      responseType: "arraybuffer",
      timeout: 120000,
    });
    const buf = Buffer.from(res.data);
    if (buf.length !== f.size || sha256(buf) !== f.sha256) {
      throw new Error(f.path + ": file yang diunduh tidak cocok (checksum)");
    }
    const dest = path.join(dir, f.path);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest + ".part", buf);
    fs.renameSync(dest + ".part", dest);
  }
  log(files.length ? `Firmware: ${files.length} file dipasang.` : "Firmware: sudah lengkap.");
}

async function repairLibraries({ appRoot, force, log }) {
  log("Memeriksa library di server...");
  const { version, replaced } = await updateLibraries(appRoot, { force, log });
  log(replaced ? `Library ${version} dipasang.` : `Library ${version} sudah terbaru.`);
}

async function repairAvrCore({ appRoot, log }) {
  log("Memasang ulang board Arduino AVR dari installer...");
  extractBundledAvrCore(appRoot);
  const st = avrCoreStatus(appRoot);
  if (!st.ok) {
    throw new Error(
      "board Arduino AVR masih belum lengkap (" +
        (st.missingTools.join(", ") || st.installed.join(",") || "tidak ada") +
        ")",
    );
  }
  log(`Board Arduino AVR ${st.installed.join(",")} siap.`);
}

const REPAIRS = {
  firmware: repairFirmware,
  libraries: repairLibraries,
  avrCore: repairAvrCore,
};

let running = false;

/**
 * Repair the given components one after another; a failure doesn't stop the others.
 * @param {{appRoot: string, appVersion: string, ids: string[], force?: boolean, emitter: import("events").EventEmitter}} opts
 */
async function repairComponents({ appRoot, appVersion, ids, force = false, emitter }) {
  if (running) {
    emitter.emit("error", { message: "Pemeriksaan komponen lain sedang berjalan." });
    return;
  }
  running = true;
  emitter.emit("start");
  const log = (message) => emitter.emit("progress", { message });
  const failed = [];
  try {
    for (const id of ids) {
      const repair = REPAIRS[id];
      if (!repair) continue;
      try {
        await repair({ appRoot, appVersion, force, log });
      } catch (e) {
        failed.push(id);
        log(`Gagal (${id}): ${e.message}`);
      }
    }
  } finally {
    running = false;
  }
  if (failed.length) {
    emitter.emit("error", {
      message:
        "Sebagian komponen gagal diunduh. Periksa koneksi internet lalu coba lagi.",
    });
  } else {
    emitter.emit("complete");
  }
}

module.exports = { checkComponents, repairComponents, badFirmware };
