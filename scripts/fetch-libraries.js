/**
 * fetch-libraries.js — put the Arduino library bundle that nomo-kit.com currently serves into
 * src/link/tools/Arduino/libraries, so installers ship it (AFMotor, Servo, NewPing, ...).
 * Without it a fresh install compiles nothing that includes a library until the first-run
 * download in src/main/sync.js finishes, and on a slow or filtered network it never does
 * ("fatal error: AFMotor.h: No such file or directory").
 *
 * Skips the download when the folder already holds the current version. Fails the build if the
 * libraries can't be installed. Called by `prebuild` in package.json.
 */
const path = require("path");
const lib = require("../src/main/library-bundle");

const ROOT = path.join(__dirname, "..");
const LIBRARIES_DIR = path.join(ROOT, "src/link/tools/Arduino/libraries");

(async () => {
  const latest = await lib.fetchLatestInfo();
  const installed = lib.readInstalledVersion(LIBRARIES_DIR);
  if (installed === latest.version && lib.hasLibraries(LIBRARIES_DIR)) {
    console.log(`[fetch-libraries] libraries ${installed} already present`);
    return;
  }
  const ok = await lib.installLibraryBundle({
    version: latest.version,
    url: latest.url,
    librariesDir: LIBRARIES_DIR,
    tempDir: path.join(ROOT, "src/link/tools/temp"),
    log: (m) => console.log("[fetch-libraries] " + m),
  });
  if (!ok) throw new Error("download did not complete");
  console.log(`[fetch-libraries] installed libraries ${latest.version} into ${LIBRARIES_DIR}`);
})().catch((e) => {
  console.error("[fetch-libraries] ERROR: " + e.message);
  process.exit(1);
});
