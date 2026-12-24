const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const CppSession = require("../../src/link/src/session/cpp");

const HEX = ":100000000C9434000C9446000C9446000C94460095\n:00000001FF\n";
const OK = { "code.ino": "void setup(){}\nvoid loop(){}\n" };

function makeSession(buildImpl) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "simbuild-"));
  const s = Object.create(CppSession.prototype);
  s._tool = null;
  s._socket = null;
  s.calls = [];
  s._newArduino = (fqbn, port) => {
    s.calls.push({ fqbn, port });
    return {
      exportDir: () => dir,
      build: async (files, lib, opts) => {
        s.calls.push({ files, opts });
        return buildImpl ? buildImpl(dir, files, opts) : (fs.writeFileSync(path.join(dir, "code.ino.hex"), HEX), "Success");
      },
    };
  };
  s.dir = dir;
  return s;
}

describe("CppSession simSupported / simBuild", () => {
  it("simSupported reports the boards", async () => {
    const s = makeSession();
    assert.deepStrictEqual(await s._handle("simSupported", {}), { ok: true, supported: true, boards: [
      "arduino:avr:uno", "arduino:avr:nano", "arduino:avr:mega", "ATTinyCore:avr:attinyx5:chip=85,clock=16pll", "rp2040:rp2040:rpipico:freq=50",
    ] });
  });

  it("simBuild returns the hex text", async () => {
    const s = makeSession();
    const r = await s._handle("simBuild", { fqbn: "arduino:avr:uno", files: OK });
    assert.strictEqual(r.hex, HEX);
    assert.strictEqual(r.memory, null);
    assert.strictEqual(s.calls[0].port, null);
    assert.deepStrictEqual(s.calls[1].opts, { exportBinaries: true });
    assert.strictEqual(s._tool, null);
  });

  it("simBuild never returns a stale hex after a failed build", async () => {
    const s = makeSession(() => "Failed");
    fs.writeFileSync(path.join(s.dir, "code.ino.hex"), "STALE");
    await assert.rejects(s._simBuild({ fqbn: "arduino:avr:uno", files: OK }), /Build failed/);
  });

  it("simBuild returns the Pico's .bin as base64, and names a missing core", async () => {
    const pico = { fqbn: "rp2040:rp2040:rpipico:freq=50", files: OK };
    const s = makeSession((dir) => (fs.writeFileSync(path.join(dir, "code.ino.bin"), Buffer.from([0, 255, 128])), "Success"));
    s._coreList = async () => [{ id: "rp2040:rp2040", installedVersion: "6.5.0" }];
    assert.strictEqual((await s._simBuild(pico)).hex, "AP+A");
    s._coreList = async () => [{ id: "arduino:avr", installedVersion: "1.8.8" }];
    await assert.rejects(s._simBuild(pico), /core not installed: rp2040:rp2040/);
    assert.strictEqual(s._tool, null);
  });

  it("simBuild rejects a board Nomo Sim does not have", async () => {
    const s = makeSession();
    await assert.rejects(s._simBuild({ fqbn: "arduino:avr:leonardo", files: OK }), /unsupported board/);
    await assert.rejects(s._simBuild({ fqbn: "toString", files: OK }), /unsupported board/);
    await assert.rejects(s._simBuild({ files: OK }), /unsupported board/);
  });

  it("simBuild rejects while another operation is running", async () => {
    const s = makeSession();
    s._tool = {};
    await assert.rejects(s._simBuild({ fqbn: "arduino:avr:uno", files: OK }), /another operation is running/);
    assert.deepStrictEqual(s._tool, {});
  });

  it("simBuild propagates Build failed and releases the tool", async () => {
    const s = makeSession(() => "Failed");
    await assert.rejects(s._simBuild({ fqbn: "arduino:avr:uno", files: OK }), /Build failed/);
    assert.strictEqual(s._tool, null);
  });

  it("CPP_API_VERSION is still 1", async () => {
    const s = makeSession();
    const r = await s._handle("cppVersion", {});
    assert.strictEqual(r.api, 1);
  });

  describe("input validation", () => {
    const bad = async (files, re) => {
      const s = makeSession();
      await assert.rejects(s._simBuild({ fqbn: "arduino:avr:uno", files }), re);
      assert.strictEqual(s.calls.length, 0, "must not start a build");
      assert.strictEqual(s._tool, null);
    };
    it("requires code.ino", () => bad({ "a.h": "x" }, /code\.ino/));
    it("rejects non-object files", () => bad(null, /files must be an object/));
    it("rejects non-string content", () => bad({ ...OK, "a.h": 5 }, /must be a string/));
    it("rejects path separators", () => bad({ ...OK, "sub/a.h": "x" }, /invalid file name/));
    it("rejects '..' in names", () => bad({ ...OK, "a..b.h": "x" }, /invalid file name/));
    it("rejects leading dot", () => bad({ ...OK, ".hidden.h": "x" }, /invalid file name/));
    it("rejects bad extension", () => bad({ ...OK, "a.txt": "x" }, /invalid file name/));
    it("rejects names of 65 chars", () => bad({ ...OK, ["a".repeat(63) + ".h"]: "x" }, /invalid file name/));
    it("rejects more than 32 files", () => {
      const files = { ...OK };
      for (let i = 0; i < 32; i++) files[`f${i}.h`] = "x";
      return bad(files, /too many files/);
    });
    it("rejects content over 1 MB", () => bad({ ...OK, "big.h": "x".repeat(1024 * 1024) }, /too large/));
    it("accepts 32 files and a 64-char name", async () => {
      const s = makeSession();
      const files = { ...OK, ["a".repeat(62) + ".h"]: "x" };
      for (let i = 0; i < 30; i++) files[`f ${i}.cpp`] = "x";
      assert.strictEqual(Object.keys(files).length, 32);
      await s._simBuild({ fqbn: "arduino:avr:uno", files });
    });
  });
});

// Integration: real Arduino class + bundled arduino-cli (skipped when absent).
const TOOLS = path.join(__dirname, "../../src/link/tools");
const CLI = path.join(TOOLS, "Arduino", "arduino-cli");
const LESSON = path.join(__dirname, "../../../nomo-sim/test/fixtures/blocks-blink/code.ino");
const YAML = path.join(TOOLS, "Arduino", "arduino-cli.yaml");
function haveAvrCore() {
  try {
    const r = require("child_process").spawnSync(CLI, ["core", "list", "--config-file", YAML], { encoding: "utf8", timeout: 20000 });
    return r.status === 0 && /arduino:avr/.test(r.stdout);
  } catch (e) {
    return false;
  }
}
const haveCli = fs.existsSync(CLI) && fs.existsSync(YAML) && fs.existsSync(LESSON) && haveAvrCore();

(haveCli ? describe : describe.skip)("simBuild with the real bundled arduino-cli", function () {
  this.timeout(180000);
  it("compiles nomo-sim's blink lesson to a hex", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "simbuild-real-"));
    const s = Object.create(CppSession.prototype);
    s._tool = null;
    s._socket = null;
    s.userDataPath = userData;
    s.toolsPath = TOOLS;
    s._sessionId = "test";
    const r = await s._simBuild({
      fqbn: "arduino:avr:uno",
      files: { "code.ino": fs.readFileSync(LESSON, "utf8") },
    });
    assert.ok(r.hex.startsWith(":"), r.hex.slice(0, 40));
    fs.rmSync(userData, { recursive: true, force: true });
  });
});

describe("CppSession dispose cleans the session build folder", () => {
  function sessionWithUserData() {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "simdispose-"));
    const s = Object.create(CppSession.prototype);
    s._tool = null;
    s._socket = null;
    s.userDataPath = userData;
    s._sessionId = "123_abcdef";
    // stubbed build: creates the scoped folder like Arduino would
    s._newArduino = () => {
      const dir = s._sessionDir();
      return {
        exportDir: () => dir,
        build: async () => {
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, "code.ino.hex"), HEX);
          return "Success";
        },
      };
    };
    return s;
  }

  it("removes cpp/<sessionId> after a build, leaving siblings alone", async () => {
    const s = sessionWithUserData();
    const sibling = path.join(s.userDataPath, "cpp", "other");
    fs.mkdirSync(sibling, { recursive: true });
    await s._handle("simBuild", { fqbn: "arduino:avr:uno", files: OK });
    assert.ok(fs.existsSync(s._sessionDir()));
    s.dispose();
    assert.ok(!fs.existsSync(s._sessionDir()));
    assert.ok(fs.existsSync(sibling));
  });

  it("keeps the folder while a tool is running", async () => {
    const s = sessionWithUserData();
    await s._handle("simBuild", { fqbn: "arduino:avr:uno", files: OK });
    s._tool = {};
    s.dispose();
    assert.ok(fs.existsSync(s._sessionDir()));
  });

  it("never deletes outside userData/cpp", () => {
    const s = sessionWithUserData();
    s._sessionId = "..";
    fs.mkdirSync(path.join(s.userDataPath, "cpp"), { recursive: true });
    s.dispose();
    assert.ok(fs.existsSync(path.join(s.userDataPath, "cpp")));
    assert.ok(fs.existsSync(s.userDataPath));
  });
});
