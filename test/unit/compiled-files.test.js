const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { assertOnlyOwnFiles, keepForNextBuild, filesInRule } = require("../../src/link/src/lib/compiled-files");
const Arduino = require("../../src/link/src/upload/arduino");

const escape = (file) => file.replace(/ /g, "\\ ");

describe("the files that went into an ESP32 program", () => {
  let base, build, object, core;
  const rule = (ending, ...files) => fs.writeFileSync(object + ending, `${escape(object)}: \\\n ${files.map(escape).join(" \\\n ")}\n`);
  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), "compiled files-"));
    build = path.join(base, "my build");
    core = path.join(base, "core");
    fs.mkdirSync(path.join(build, "sketch"), { recursive: true });
    fs.mkdirSync(core);
    object = path.join(build, "sketch", "code.ino.cpp.o");
    fs.writeFileSync(object, "");
    rule(".all.d", path.join(build, "sketch", "code.ino.cpp"), path.join(core, "Arduino.h"));
    rule(".as.d", "code.ino.cpp", path.join(os.tmpdir(), "ccmBrZsb.s"));
  });
  afterEach(() => fs.rmSync(base, { recursive: true, force: true }));
  const check = () => assertOnlyOwnFiles(build, [build, core, undefined]);

  it("may be the sketch, the build and the cores", () => check());
  it("may not be another file, included or assembled in", () => {
    for (const ending of [".all.d", ".as.d"]) {
      const before = fs.readFileSync(object + ending);
      for (const file of [path.join(base, "secret file.txt"), path.join(core, "..", "secret"), `${core}-other/x`, "../secret"]) {
        rule(ending, "code.ino.cpp", file);
        assert.throws(check, /outside the project/, `${ending} ${file}`);
      }
      fs.writeFileSync(object + ending, before);
    }
  });
  it("must be known: no list, no program", () => {
    fs.rmSync(`${object}.as.d`);
    assert.throws(check, /missing/);
    fs.rmSync(object);
    assert.throws(check, /missing/);
    fs.writeFileSync(object, "");
    fs.writeFileSync(`${object}.as.d`, "");
    assert.throws(check, /can't be read/);
  });
  it("reads names with spaces, # and $, and Windows paths", () => {
    assert.deepStrictEqual(filesInRule("C:\\b\\x.o: C:\\My\\ Files\\a.h \\\r\n /b\\#c/$$d\n"), ["C:\\My Files\\a.h", "/b#c/$d"]);
  });
  it("keeps the lists where arduino-cli looks for them", () => {
    keepForNextBuild(build);
    assert.ok(fs.existsSync(path.join(build, "sketch", "code.ino.cpp.d")));
  });
});

describe("a sketch may not set compiler options", () => {
  for (const name of ["build_opt.h", "BUILD_OPT.H", "code.ino.globals.h"]) {
    it(name, async () => {
      const tool = Object.assign(Object.create(Arduino.prototype), { _codeFolderPath: os.tmpdir() });
      await assert.rejects(tool.build({ "code.ino": "", [name]: "-wrapper x" }), /compiler options/);
    });
  }
});
