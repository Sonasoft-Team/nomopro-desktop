const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const AdmZip = require("adm-zip");

const CppSession = require("../../src/link/src/session/cpp");

const CIRCUIT = { parts: [{ id: "uno", type: "arduino-uno" }], wires: [] };
const FILES = { "code.ino": "void setup(){}\nvoid loop(){}\n", "util.h": "// h\n" };

function makeSession() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sketchcircuit-"));
  const s = Object.create(CppSession.prototype);
  s.userDataPath = dir;
  s.dir = dir;
  return s;
}

describe("CppSession sketch circuit persistence", () => {
  it("sketchSave/sketchLoad round-trip circuit", async () => {
    const s = makeSession();
    await s._handle("sketchSave", { name: "ping", files: FILES, circuit: CIRCUIT });
    const r = await s._handle("sketchLoad", { name: "ping" });
    assert.deepStrictEqual(r, { name: "ping", files: FILES, circuit: CIRCUIT });
  });

  it("legacy sketch without circuit loads circuit null", async () => {
    const s = makeSession();
    fs.mkdirSync(s._sketchesDir(), { recursive: true });
    fs.writeFileSync(
      s._sketchPath("old"),
      JSON.stringify({ name: "old", files: FILES, savedAt: 1 }),
    );
    const r = await s._handle("sketchLoad", { name: "old" });
    assert.strictEqual(r.circuit, null);
    assert.deepStrictEqual(r.files, FILES);
  });

  it("a stored non-object circuit (array) loads back null", async () => {
    const s = makeSession();
    fs.mkdirSync(s._sketchesDir(), { recursive: true });
    fs.writeFileSync(
      s._sketchPath("arr"),
      JSON.stringify({ name: "arr", files: FILES, circuit: [1, 2] }),
    );
    assert.strictEqual((await s._handle("sketchLoad", { name: "arr" })).circuit, null);
  });

  it("sketchSave without circuit loads back null", async () => {
    const s = makeSession();
    await s._handle("sketchSave", { name: "nc", files: FILES });
    assert.strictEqual((await s._handle("sketchLoad", { name: "nc" })).circuit, null);
  });

  it("disk save writes circuit.json beside the sketch, disk open returns it and files exclude it", async () => {
    const s = makeSession();
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "sketchparent-"));
    s._showOpenDialog = async () => ({ canceled: false, filePaths: [parent] });
    await s._handle("sketchSaveDisk", { name: "ping", files: FILES, circuit: CIRCUIT });
    const target = path.join(parent, "ping");
    assert.deepStrictEqual(
      JSON.parse(fs.readFileSync(path.join(target, "circuit.json"), "utf8")),
      CIRCUIT,
    );
    s._showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
    const r = await s._handle("sketchOpenDisk", {});
    assert.deepStrictEqual(r.circuit, CIRCUIT);
    assert.deepStrictEqual(Object.keys(r.files).sort(), ["code.ino", "util.h"]);
  });

  it("disk open of a folder with circuit.json returns circuit and files exclude it", async () => {
    const s = makeSession();
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sk-")), "blink");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "blink.ino"), "void setup(){}\n");
    fs.writeFileSync(path.join(dir, "circuit.json"), JSON.stringify(CIRCUIT));
    s._showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
    const r = await s._handle("sketchOpenDisk", {});
    assert.deepStrictEqual(r.circuit, CIRCUIT);
    assert.deepStrictEqual(Object.keys(r.files), ["code.ino"]);
  });

  it("disk open without circuit.json or with a corrupt one gives null", async () => {
    const s = makeSession();
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sk-")), "blink");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "blink.ino"), "x");
    s._showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
    assert.strictEqual((await s._handle("sketchOpenDisk", {})).circuit, null);
    fs.writeFileSync(path.join(dir, "circuit.json"), "{not json");
    assert.strictEqual((await s._handle("sketchOpenDisk", {})).circuit, null);
  });

  it("zip export then import restores circuit.json and files exclude it", async () => {
    const s = makeSession();
    const zipPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "z-")), "ping.zip");
    s._cli = (args) => args;
    // stand-in for `arduino-cli sketch archive <dir> <zip> -f`
    s._runCli = async (args) => {
      const [, , src, out] = args;
      const z = new AdmZip();
      for (const f of fs.readdirSync(src)) z.addLocalFile(path.join(src, f), path.basename(src));
      z.writeZip(out);
    };
    s._showSaveDialog = async () => ({ canceled: false, filePath: zipPath });
    await s._handle("sketchExportZip", { name: "ping", files: FILES, circuit: CIRCUIT });
    const names = new AdmZip(zipPath).getEntries().map((e) => path.basename(e.entryName));
    assert.ok(names.includes("circuit.json"));

    s._showOpenDialog = async () => ({ canceled: false, filePaths: [zipPath] });
    const r = await s._handle("sketchImportZip", {});
    assert.deepStrictEqual(r.circuit, CIRCUIT);
    assert.deepStrictEqual(Object.keys(r.files).sort(), ["code.ino", "util.h"]);
  });

  it("zip import without circuit.json gives null", async () => {
    const s = makeSession();
    const zipPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "z-")), "a.zip");
    const z = new AdmZip();
    z.addFile("a/a.ino", Buffer.from("x"));
    z.writeZip(zipPath);
    s._showOpenDialog = async () => ({ canceled: false, filePaths: [zipPath] });
    assert.strictEqual((await s._handle("sketchImportZip", {})).circuit, null);
  });

  describe("validation and stale files", () => {
    const BIG = 2 * 1024 * 1024 + 10;

    function diskFolder(circuitText) {
      const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sk-")), "blink");
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, "blink.ino"), "x");
      if (circuitText != null) fs.writeFileSync(path.join(dir, "circuit.json"), circuitText);
      return dir;
    }

    it("oversize circuit.json on disk open gives null", async () => {
      const s = makeSession();
      const dir = diskFolder(JSON.stringify({ pad: "a".repeat(BIG) }));
      s._showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
      const r = await s._handle("sketchOpenDisk", {});
      assert.strictEqual(r.circuit, null);
      assert.deepStrictEqual(Object.keys(r.files), ["code.ino"]);
    });

    it("array circuit.json on disk open gives null", async () => {
      const s = makeSession();
      const dir = diskFolder("[1,2]");
      s._showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
      assert.strictEqual((await s._handle("sketchOpenDisk", {})).circuit, null);
    });

    it("oversize or array circuit.json in a zip gives null", async () => {
      for (const text of [JSON.stringify({ pad: "a".repeat(BIG) }), "[1]"]) {
        const s = makeSession();
        const zipPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "z-")), "a.zip");
        const z = new AdmZip();
        z.addFile("a/a.ino", Buffer.from("x"));
        z.addFile("a/circuit.json", Buffer.from(text));
        z.writeZip(zipPath);
        s._showOpenDialog = async () => ({ canceled: false, filePaths: [zipPath] });
        const r = await s._handle("sketchImportZip", {});
        assert.strictEqual(r.circuit, null);
        assert.deepStrictEqual(Object.keys(r.files), ["code.ino"]);
      }
    });

    it("saves reject an array or oversize circuit", async () => {
      const s = makeSession();
      s._showOpenDialog = async () => ({ canceled: false, filePaths: [os.tmpdir()] });
      s._showSaveDialog = async () => ({ canceled: false, filePath: path.join(os.tmpdir(), "x.zip") });
      for (const bad of [[1], { pad: "a".repeat(BIG) }, "str"]) {
        for (const m of ["sketchSave", "sketchSaveDisk", "sketchExportZip"]) {
          await assert.rejects(
            s._handle(m, { name: "ping", files: FILES, circuit: bad }),
            /invalid circuit/,
          );
        }
      }
    });

    it("disk save with null circuit removes a stale circuit.json", async () => {
      const s = makeSession();
      const parent = fs.mkdtempSync(path.join(os.tmpdir(), "sketchparent-"));
      s._showOpenDialog = async () => ({ canceled: false, filePaths: [parent] });
      const target = path.join(parent, "ping");
      await s._handle("sketchSaveDisk", { name: "ping", files: FILES, circuit: CIRCUIT });
      assert.ok(fs.existsSync(path.join(target, "circuit.json")));
      await s._handle("sketchSaveDisk", { name: "ping", files: FILES, circuit: null });
      assert.ok(!fs.existsSync(path.join(target, "circuit.json")));
      s._showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
      assert.strictEqual((await s._handle("sketchOpenDisk", {})).circuit, null);
    });
  });
});
