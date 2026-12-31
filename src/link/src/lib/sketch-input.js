// Checks what a page asks to compile, before any of it becomes a path or an arduino-cli argument.
const os = require("os");
const path = require("path");

// vendor:architecture:board[:option=value,...], as arduino-cli prints them. No path separators, and no
// part starts with a dot, so none is "..".
const ID = "[A-Za-z0-9_][A-Za-z0-9_.-]*";
const OPTION = "[A-Za-z0-9_.-]+=[A-Za-z0-9_.+=-]*";
const FQBN_RE = new RegExp(`^${ID}:${ID}:${ID}(:${OPTION}(,${OPTION})*)?$`);
const FQBN_MAX = 1024;

/** The board as a string. `fqbn` may be an object with a value per platform (openblock-vm devices). */
function resolveFqbn(fqbn) {
  const value =
    fqbn && typeof fqbn === "object" && Object.prototype.hasOwnProperty.call(fqbn, os.platform())
      ? fqbn[os.platform()]
      : fqbn;
  if (typeof value !== "string" || value.length > FQBN_MAX || !FQBN_RE.test(value)) {
    throw new Error("invalid board (fqbn)");
  }
  return value;
}

/** path.join(base, ...parts), or an error if that is not inside `base`. */
function pathInside(base, ...parts) {
  const root = path.resolve(base);
  const target = path.resolve(root, ...parts);
  if (!target.startsWith(root + path.sep)) throw new Error("path outside its folder");
  return target;
}

// What Nomo C++ creates, opens and imports.
const SKETCH_FILE_EXT = [".ino", ".h", ".hpp", ".cpp", ".c", ".cc", ".S"];
const NAME_MAX = 128;

/**
 * Throws unless every name is a plain source file name. Others would end up in the sketch folder too, and
 * arduino-cli takes instructions from some of them (sketch.yaml).
 */
function assertSketchFiles(files) {
  for (const name of Object.keys(files)) {
    if (
      name.length > NAME_MAX ||
      // eslint-disable-next-line no-control-regex
      /[\\/:*?"<>|\x00-\x1f]/.test(name) ||
      /^[.\s-]/.test(name) ||
      !SKETCH_FILE_EXT.includes(path.extname(name))
    ) {
      throw new Error(`invalid file name: ${name}`);
    }
    if (typeof files[name] !== "string") throw new Error(`file content must be a string: ${name}`);
  }
}

module.exports = { resolveFqbn, pathInside, assertSketchFiles, SKETCH_FILE_EXT };
