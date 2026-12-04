/**
 * firmware-manifest.js — write src/main/firmware-manifest.json, the list (path, size, sha256)
 * of the firmware images committed in src/link/firmwares. Tools → "Check Upload Components"
 * (src/main/components.js) uses it to find missing or corrupt images and re-download them
 * from this repository at the app's tag. It lives outside src/link because a link update
 * (sync.js syncLink) replaces the whole src/link folder.
 *
 *   node scripts/firmware-manifest.js          rewrite the manifest after changing firmwares
 *   node scripts/firmware-manifest.js --check  fail if the manifest doesn't match (smoke test)
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.join(__dirname, "..");
const FIRMWARE_DIR = path.join(ROOT, "src/link/firmwares");
const MANIFEST = path.join(ROOT, "src/main/firmware-manifest.json");

function walk(dir, base = "") {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const rel = base ? base + "/" + e.name : e.name;
    if (e.isDirectory()) out.push(...walk(path.join(dir, e.name), rel));
    else out.push(rel);
  }
  return out;
}

function build() {
  const files = walk(FIRMWARE_DIR)
    .sort()
    .map((rel) => {
      const buf = fs.readFileSync(path.join(FIRMWARE_DIR, rel));
      return {
        path: rel,
        size: buf.length,
        sha256: crypto.createHash("sha256").update(buf).digest("hex"),
      };
    });
  return JSON.stringify({ files }, null, 2) + "\n";
}

const want = build();
if (process.argv.includes("--check")) {
  const have = fs.existsSync(MANIFEST) ? fs.readFileSync(MANIFEST, "utf8") : "";
  if (have !== want) {
    console.error(
      "src/main/firmware-manifest.json does not match src/link/firmwares — run: node scripts/firmware-manifest.js",
    );
    process.exit(1);
  }
  console.log("firmware manifest matches src/link/firmwares");
} else {
  fs.writeFileSync(MANIFEST, want);
  console.log("wrote " + path.relative(ROOT, MANIFEST));
}
