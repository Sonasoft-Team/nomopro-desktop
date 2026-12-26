// Which files of this computer went into a compiled ESP32 program. A Nomo Sim project may come from anybody,
// and a simulated ESP32 can send what is in its program over the network. Looking for `.incbin` or
// `#include "/..."` in the source is not enough (macros, pasted strings, section names), so the
// compiler and the assembler write down every file they read, and a program that holds anything else than
// the sketch, the cores and the libraries is never handed over.
//   RECORD_FILES                       arduino-cli build properties that make them write the lists
//   assertOnlyOwnFiles(build, roots)   throws if the sketch read a file outside the folders `roots`, or a
//                                      list is missing
const fs = require("fs");
const path = require("path");

const INCLUDED = ".all.d", ASSEMBLED = ".as.d";
// -Wp,-MD and not -MD: the cores pass -MMD, which wins, and leaves out what a sketch calls a system header.
const FLAGS = `"-Wp,-MD,{object_file}${INCLUDED}" "-Wa,--MD,{object_file}${ASSEMBLED}"`;
const RECORD_FILES = ["c", "cpp", "S"].map((language) => `compiler.${language}.extra_flags=${FLAGS}`);
// gcc's own file between compiler and assembler
const BETWEEN_RE = /^cc[A-Za-z0-9]+\.s$/;

function allFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? allFiles(full) : [full];
  });
}

// The files in a Makefile rule "target: file file \<newline> file", where a space in a name is "\ ".
function filesInRule(text) {
  const names = text.replace(/\\\r?\n/g, " ").match(/(?:\\[ #]|\$\$|\S)+/g) || [];
  const plain = names.map((name) => name.replace(/\\([ #])/g, "$1").replace(/\$\$/g, "$"));
  const target = plain.findIndex((name) => name.endsWith(":"));
  if (target < 0) throw new Error("the list of compiled files can't be read");
  return plain.slice(target + 1);
}

const forms = (file) => {
  const list = [path.resolve(file)];
  try { list.push(fs.realpathSync.native(file)); } catch (_) { /* it is gone */ }
  return process.platform === "win32" ? list.map((f) => f.toLowerCase()) : list;
};

function assertOnlyOwnFiles(buildPath, roots) {
  const inside = roots.filter(Boolean).flatMap(forms).map((root) => root.replace(/[\\/]+$/, "") + path.sep);
  const isOwn = (file) => forms(file).some((form) => inside.some((root) => form.startsWith(root)));
  const objects = allFiles(path.join(buildPath, "sketch")).filter((file) => file.endsWith(".o"));
  if (!objects.length) throw new Error("the list of compiled files is missing");
  for (const object of objects) {
    for (const ending of [INCLUDED, ASSEMBLED]) {
      if (!fs.existsSync(object + ending)) throw new Error("the list of compiled files is missing");
      for (const file of filesInRule(fs.readFileSync(object + ending, "utf8"))) {
        // a relative name starts from a folder of the app or the build, unless it climbs out
        if (path.isAbsolute(file) ? BETWEEN_RE.test(path.basename(file)) || isOwn(file) : !path.normalize(file).startsWith("..")) continue;
        throw new Error(`the program may not contain files from outside the project: ${file}`);
      }
    }
  }
}

// arduino-cli compiles a file again unless its list is there under the usual name.
function keepForNextBuild(buildPath) {
  for (const file of allFiles(buildPath)) {
    if (file.endsWith(`.o${INCLUDED}`)) fs.copyFileSync(file, `${file.slice(0, -`.o${INCLUDED}`.length)}.d`);
  }
}

module.exports = { RECORD_FILES, assertOnlyOwnFiles, keepForNextBuild, filesInRule };
