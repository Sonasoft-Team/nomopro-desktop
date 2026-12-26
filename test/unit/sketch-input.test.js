const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { resolveFqbn, pathInside, assertSketchFiles } = require("../../src/link/src/lib/sketch-input");
const Arduino = require("../../src/link/src/upload/arduino");
const CppSession = require("../../src/link/src/session/cpp");
const SerialportSession = require("../../src/link/src/session/serialport");

// Every board of openblock-vm src/devices (Pro and Jr), and forms arduino-cli prints for others.
const BOARDS = [
  "arduino:avr:uno", "arduino:avr:nano:cpu=atmega328old", "arduino:avr:mega:cpu=atmega2560", "arduino:avr:leonardo",
  "SparkFun:avr:makeymakey", "arduino:mbed_nano:nano33ble", "arduino:renesas_uno:unor4wifi",
  "esp8266:esp8266:generic:baud=921600", "esp32:esp32:esp32:UploadSpeed=460800,PSRAM=enabled",
  "esp32:esp32:esp32:JTAGAdapter=default,PSRAM=enabled,PartitionScheme=default,CPUFreq=240,FlashMode=qio,FlashFreq=80,FlashSize=4M,UploadSpeed=921600,LoopCore=1,EventsCore=1,DebugLevel=none,EraseFlash=none",
  "rp2040:rp2040:rpipico:flash=2097152_65536,freq=133,opt=Small,rtti=Disabled,dbgport=Disabled,dbglvl=None,usbstack=picosdk",
  "Maixduino:k210:m1:toolsloc=default,clksrc=400,burn_baudrate=2000000,burn_tool_firmware=dan",
  "STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8,upload_method=swdMethod", "teensy:avr:teensy41:keys=en-us", "ATTinyCore:avr:attinyx5:clock=16.5",
];
const BAD = [
  "../../../x:y:z", "a:b:../../evil", "a:b:..", "..:b:c", "a:b:c/d", "a:b:c\\d", "a:b", "uno", "", "a:b:c:", "a:b:c:cpu", "a:b:c:cpu=../x",
  "arduino:avr:uno\n", "arduino:avr:uno --build-property x=y", "--help", "/tmp/x:a:b", null, undefined, 5, {}, [], { other: "arduino:avr:uno" },
  { [os.platform()]: "../..:b:c" }, `arduino:avr:uno:a=${"x".repeat(2000)}`,
];
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "sketch-input-"));
const tools = path.join(__dirname, "../../src/link/tools");
const arduino = (dir, fqbn, extra) => {
  const init = Arduino.prototype.initArduinoCli;
  Arduino.prototype.initArduinoCli = () => {};
  try { return new Arduino("", { type: "arduino", fqbn, ...extra }, dir, tools, () => {}); } finally { Arduino.prototype.initArduinoCli = init; }
};

describe("what may be compiled", () => {
  it("accepts the boards we use, as text or per platform", () => {
    for (const b of BOARDS) {
      assert.strictEqual(resolveFqbn(b), b);
      assert.strictEqual(resolveFqbn({ win32: b, darwin: b, linux: b }), b);
    }
  });
  it("refuses anything else, and touches no folder", () => {
    const dir = tmp();
    for (const b of BAD) {
      assert.throws(() => resolveFqbn(b), /invalid board/, String(b));
      assert.throws(() => arduino(dir, b), /invalid board/);
    }
    assert.deepStrictEqual(fs.readdirSync(dir), []);
  });
  it("keeps build folders inside the session folder", () => {
    const dir = tmp();
    for (const b of BOARDS) assert.ok(arduino(dir, b)._codeFolderPath.startsWith(path.join(dir, "arduino") + path.sep), b);
    assert.strictEqual(path.basename(arduino(dir, "arduino:avr:uno")._projectfilePath), "arduino_avr_uno"); // as before
    for (const p of ["..", ".", "../x", "a/../../x", "/etc"]) assert.throws(() => pathInside(dir, p), /outside/);
  });

  it("accepts the file names Nomo C++ makes", () => {
    assertSketchFiles({ "code.ino": "", "my sensor (2).h": "", "_a.hpp": "", "b.cpp": "", "c.c": "", "d.cc": "", "e.S": "", "données.h": "" });
  });
  const BAD_NAMES = ["../x.h", "a/b.h", "a\\b.h", "C:x.h", ".hidden.h", "-o.c", "sketch.yaml", "platform.txt", "x.a", "x.h.exe", "noext", "", "x\0.h", "a".repeat(200) + ".h"];
  it("refuses other names in every build, and leaves the old sketch alone", async () => {
    const dir = tmp(), a = arduino(dir, "arduino:avr:uno");
    fs.mkdirSync(a._codeFolderPath, { recursive: true });
    fs.writeFileSync(a._codefilePath, "old");
    for (const name of BAD_NAMES) {
      await assert.rejects(a.build({ "code.ino": "", [name]: "" }), /invalid file name/, name);
    }
    await assert.rejects(a.build({ "code.ino": {} }), /must be a string/);
    assert.deepStrictEqual(fs.readdirSync(a._codeFolderPath), ["code.ino"]);
    assert.strictEqual(fs.readFileSync(a._codefilePath, "utf8"), "old");
  });
  it("flashes only bundled realtime firmware", async () => {
    const flashed = [];
    const flash = (firmware) => { const a = arduino(tmp(), "arduino:avr:uno", { firmware }); a.flash = async (p) => flashed.push(path.relative(path.join(tools, "../firmwares/arduino"), p)); return a.flashRealtimeFirmware(); };
    await flash("arduinoUnoRealtime.ino.standard.hex");
    assert.deepStrictEqual(flashed, ["arduinoUnoRealtime.ino.standard.hex"]);
    assert.throws(() => flash("../../../../secret"), /outside/);
  });
});

describe("C++ session", () => {
  const session = () => {
    const s = Object.create(CppSession.prototype);
    Object.assign(s, { _tool: null, _socket: null, userDataPath: tmp(), toolsPath: tools, _sessionId: "s1", _configFile: "cfg", ran: [] });
    s._runCliStream = s._cliJson = async (args) => { s.ran.push(args); return { ok: true }; };
    return s;
  };
  it("refuses a bad board in every method that takes one", async () => {
    const s = session();
    for (const m of ["verify", "exportBinary", "simBuild", "boardDetails"]) await assert.rejects(s._handle(m, { fqbn: "a:b:../../x", files: { "code.ino": "" } }), /invalid board|unsupported board/, m);
    await assert.rejects(s._handle("upload", { fqbn: "a:b:../../x", port: "COM-test", files: { "code.ino": "" } }), /invalid board/);
    assert.deepStrictEqual([s.ran, s._tool, fs.readdirSync(s.userDataPath)], [[], null, []]);
  });
  it("changes only Nomo C++'s switches, only on or off", async () => {
    const s = session();
    for (const key of ["sketch.always_export_binaries", "library.enable_unsafe_install", "metrics.enabled"]) await s._handle("configSet", { key, value: "true" });
    assert.strictEqual(s.ran.length, 3);
    for (const [key, value] of [["directories.data", "/tmp/x"], ["directories.user", "x"], ["board_manager.additional_urls", "http://evil"], ["network.proxy", "http://evil"], ["__proto__", "true"], ["", "true"], ["metrics.enabled", "--config-file=x"], ["metrics.enabled", undefined]]) {
      await assert.rejects(s._handle("configSet", { key, value }), /can't be changed|true or false/, key);
    }
    assert.strictEqual(s.ran.length, 3);
  });
  it("saves and exports only source files", async () => {
    const s = session();
    s._showOpenDialog = s._showSaveDialog = () => assert.fail("asked before checking");
    for (const m of ["sketchSaveDisk", "sketchExportZip"]) await assert.rejects(s._handle(m, { name: "x", files: { "run.sh": "" } }), /invalid file name/);
  });
});

describe("serial session", () => {
  it("reports a bad board as a failed upload", async () => {
    const s = Object.create(SerialportSession.prototype), sent = [];
    Object.assign(s, { peripheral: { path: "x" }, peripheralParams: { peripheralConfig: { config: { baudRate: 9600 } } }, userDataPath: tmp(), toolsPath: tools, _socket: {} });
    s.sendRemoteRequest = (m, p) => sent.push([m, p]);
    s.disconnect = () => assert.fail("disconnected");
    await s.upload({ message: "", encoding: "utf8", config: { type: "arduino", fqbn: "a:b:../../x" } });
    await s.uploadFirmware({ type: "arduino", fqbn: "../..:b:c", firmware: "x" });
    assert.deepStrictEqual(sent.map(([m]) => m), ["uploadError", "uploadError"]);
    assert.match(sent[0][1].message, /invalid board/);
    assert.deepStrictEqual(fs.readdirSync(s.userDataPath), []);
  });
});
