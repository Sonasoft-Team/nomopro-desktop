const fs = require("fs");
const { spawn, spawnSync } = require("child_process");
const path = require("path");
const ansi = require("ansi-string");
const yaml = require("js-yaml");
const os = require("os");
const {
  resolveArduinoConfigFile,
} = require("../lib/arduino-config-path");
const traceLog = require("../lib/trace-log");

const AVRDUDE_STDOUT_GREEN_START = /Reading \||Writing \|/g;
const AVRDUDE_STDOUT_GREEN_END = /%/g;
const AVRDUDE_STDOUT_WHITE = /avrdude done/g;
const AVRDUDE_STDOUT_RED_START =
  /can't open device|programmer is not responding/g;
const AVRDUDE_STDERR_RED_IGNORE = /Executable segment sizes/g;

const ABORT_STATE_CHECK_INTERVAL = 100;

class Arduino {
  constructor(peripheralPath, config, userDataPath, toolsPath, sendstd) {
    if (peripheralPath == "update") {
      this._peripheralPath = peripheralPath;
      this._arduinoPath = path.join(toolsPath, "Arduino");
      this._arduinoCliPath = path.join(this._arduinoPath, "arduino-cli");
      this._configFile = resolveArduinoConfigFile(this._arduinoPath);
      this._sendstd = sendstd;
    } else {
      this._peripheralPath = peripheralPath;
      this._config = config;
      this._userDataPath = userDataPath;
      this._arduinoPath = path.join(toolsPath, "Arduino");
      this._configFile = resolveArduinoConfigFile(this._arduinoPath);
      this._sendstd = sendstd;

      this._abort = false;

      // If the fqbn is an object means the value of this parameter is
      // different under different systems.
      if (typeof this._config.fqbn === "object") {
        this._config.fqbn = this._config.fqbn[os.platform()];
      }

      const projectPathName = `${this._config.fqbn.replace(/:/g, "_")}_project`
        .split(/_/)
        .splice(0, 3)
        .join("_");
      this._projectfilePath = path.join(
        userDataPath,
        "arduino",
        projectPathName,
      );

      this._arduinoCliPath = path.join(this._arduinoPath, "arduino-cli");

      this._codeFolderPath = path.join(this._projectfilePath, "code");
      this._codefilePath = path.join(this._codeFolderPath, "code.ino");
      this._buildPath = path.join(this._projectfilePath, "build");
      this._exportPath = path.join(this._projectfilePath, "export");
    }

    this.initArduinoCli();
  }

  initArduinoCli() {
    // config file (arduino-cli.yaml) is shipped with the app with correct paths
    if (!fs.existsSync(this._configFile)) {
      traceLog.trace(
        "config",
        `missing, running config init -> ${this._configFile}`,
      );
      spawnSync(this._arduinoCliPath, [
        "config",
        "init",
        "--config-file",
        this._configFile,
      ]);
    }
    traceLog.trace(
      "config",
      `file=${this._configFile} exists=${fs.existsSync(this._configFile)}`,
    );
  }

  abortUpload() {
    this._abort = true;
  }

  // Folder tempat `--output-dir` menaruh .hex/.bin hasil compile.
  exportDir() {
    return this._exportPath;
  }

  build(code, library = [], options = {}) {
    return new Promise((resolve, reject) => {
      if (!fs.existsSync(this._codeFolderPath)) {
        fs.mkdirSync(this._codeFolderPath, { recursive: true });
      }

      try {
        if (code && typeof code === "object") {
          // Multi-file sketch (mode C++). Wajib ada "code.ino" — nama wajib
          // cocok dengan folder sketch "code" agar setup() terdeteksi.
          if (!Object.prototype.hasOwnProperty.call(code, "code.ino")) {
            return reject(
              new Error("multi-file sketch must contain a 'code.ino' entry"),
            );
          }
          // Folder sketch dipakai ulang antar build. Bersihkan dulu supaya
          // file yang dihapus/di-rename di frontend tidak tetap ikut
          // ter-compile.
          fs.rmSync(this._codeFolderPath, { recursive: true, force: true });
          fs.mkdirSync(this._codeFolderPath, { recursive: true });
          for (const name of Object.keys(code)) {
            const safe = path.basename(name);
            if (safe !== name) continue; // tolak path traversal
            fs.writeFileSync(path.join(this._codeFolderPath, safe), code[name]);
          }
        } else {
          fs.writeFileSync(this._codefilePath, code);
        }
      } catch (err) {
        return reject(err);
      }

      const args = [
        "compile",
        "--config-file",
        this._configFile,
        "--fqbn",
        this._config.fqbn,
        "--libraries",
        path.join(this._arduinoPath, "libraries"),
        "--warnings=none",
        "--verbose",
        "--build-path",
        this._buildPath,
        this._codeFolderPath,
      ];

      // if extensions library to not empty
      library.forEach((lib) => {
        if (fs.existsSync(lib)) {
          args.splice(5, 0, "--libraries", lib);
        }
      });

      // Flag WAJIB sebelum path sketch (posisional) — kalau ditaruh setelahnya
      // arduino-cli mengabaikannya dan tak ada biner yang diekspor.
      if (options.exportBinaries) {
        args.splice(args.length - 1, 0, "--export-binaries", "--output-dir", this._exportPath);
      }

      for (const property of options.properties || []) {
        args.splice(args.length - 1, 0, "--build-property", property);
      }

      const started = Date.now();
      const fqbn = (this._config && this._config.fqbn) || "update";
      const fileCount =
        code && typeof code === "object" ? Object.keys(code).length : 1;
      traceLog.trace(
        "build",
        `compile START fqbn=${fqbn} files=${fileCount}`,
      );
      const arduinoBuilder = spawn(this._arduinoCliPath, args, {
        cwd: this._arduinoPath,
      });

      arduinoBuilder.stderr.on("data", (buf) => {
        const data = buf.toString();

        if (data.search(AVRDUDE_STDERR_RED_IGNORE) !== -1) {
          // eslint-disable-line no-negated-condition
          this._sendstd(data);
        } else {
          this._sendstd(ansi.red + data);
        }
      });
      let counter = 1;
      arduinoBuilder.stdout.on("data", (buf) => {
        const data = buf.toString();
        let ansiColor = null;

        if (data.search(/Sketch uses|Global variables/g) === -1) {
          ansiColor = ansi.clear;
          if (counter == 1) {
            counter++;
            this._sendstd(
              ansiColor +
                "Compiling sketch...\nDont close this window.\nThis may take a few minutes.\n",
            );
          }
        } else {
          ansiColor = ansi.green_dark;
          this._sendstd(ansiColor + data);
        }
      });

      const listenAbortSignal = setInterval(() => {
        if (this._abort) {
          arduinoBuilder.kill();
          return resolve("Aborted");
        }
      }, ABORT_STATE_CHECK_INTERVAL);

      arduinoBuilder.on("exit", (outCode) => {
        clearInterval(listenAbortSignal);
        traceLog.trace(
          "build",
          `compile exit=${outCode} ${Date.now() - started}ms fqbn=${fqbn}`,
        );
        this._sendstd(`${ansi.clear}\r\n`); // End ansi color setting
        switch (outCode) {
          case null:
            // process be killed, do nothing.
            break;
          case 0:
            return resolve("Success");
          case 1:
            return reject(new Error("Build failed"));
          case 2:
            return reject(new Error("Sketch not found"));
          case 3:
            return reject(
              new Error("Invalid (argument for) commandline optiond"),
            );
          case 4:
            return reject(
              new Error("Preference passed to --get-pref does not exist"),
            );
          default:
            return reject(new Error("Unknown error"));
        }
      });
    });
  }

  _insertStr(soure, start, newStr) {
    return soure.slice(0, start) + newStr + soure.slice(start);
  }

  async flash(firmwarePath = null, options = {}) {
    const args = [
      "upload",
      "--config-file",
      this._configFile,
      "--fqbn",
      this._config.fqbn,
      "--verbose",
      `-p${this._peripheralPath}`,
    ];
    // --verify menambah waktu; bisa di-skip lewat opsi.
    if (!options.skipVerify) {
      args.push("--verify");
    }

    // for k210 we must specify the programmer used as kflash
    if (this._config.fqbn.startsWith("Maixduino:k210:")) {
      args.push("-Pkflash");
    }

    if (firmwarePath) {
      args.push("--input-file", firmwarePath, firmwarePath);
    } else {
      args.push("--input-dir", this._buildPath);
    }

    return new Promise((resolve, reject) => {
      const started = Date.now();
      const fqbn = (this._config && this._config.fqbn) || "update";
      traceLog.trace("build", `upload START fqbn=${fqbn} port=${this._peripheralPath}`);
      const avrdude = spawn(this._arduinoCliPath, args, {
        cwd: this._arduinoPath,
      });

      // Simpan ekor stderr untuk pesan error yang benar (bukan selalu "avrdude").
      let errTail = "";
      avrdude.stderr.on("data", (buf) => {
        errTail = (errTail + buf.toString()).slice(-800);
        let data = buf.toString();

        // todo: Because the feacture of avrdude sends STD information intermittently.
        // There should be a better way to handle these mesaage.
        if (data.search(AVRDUDE_STDOUT_GREEN_START) !== -1) {
          data = this._insertStr(
            data,
            data.search(AVRDUDE_STDOUT_GREEN_START),
            ansi.green_dark,
          );
        }
        if (data.search(AVRDUDE_STDOUT_GREEN_END) !== -1) {
          data = this._insertStr(
            data,
            data.search(AVRDUDE_STDOUT_GREEN_END) + 1,
            ansi.clear,
          );
        }
        if (data.search(AVRDUDE_STDOUT_WHITE) !== -1) {
          data = this._insertStr(
            data,
            data.search(AVRDUDE_STDOUT_WHITE),
            ansi.clear,
          );
        }
        if (data.search(AVRDUDE_STDOUT_RED_START) !== -1) {
          data = this._insertStr(
            data,
            data.search(AVRDUDE_STDOUT_RED_START),
            ansi.red,
          );
        }
        this._sendstd(data);
      });

      avrdude.stdout.on("data", (buf) => {
        // It seems that avrdude didn't use stdout.
        const data = buf.toString();
        this._sendstd(data);
      });

      avrdude.on("exit", (code) => {
        traceLog.trace(
          "build",
          `upload exit=${code} ${Date.now() - started}ms fqbn=${fqbn}`,
        );
        switch (code) {
          case 0:
            if (
              this._config.fqbn === "arduino:avr:leonardo" ||
              this._config.fqbn === "SparkFun:avr:makeymakey" ||
              this._config.fqbn.indexOf("rp2040:rp2040") !== -1 ||
              this._config.fqbn === "arduino:mbed_nano:nano33ble"
            ) {
              // Waiting for usb rerecognize.
              const wait = (ms) => new Promise((relv) => setTimeout(relv, ms));
              // Darwin and linux will take more time to rerecognize device.
              if (os.platform() === "darwin" || os.platform() === "linux") {
                wait(3000).then(() => resolve("Success"));
              } else {
                wait(1000).then(() => resolve("Success"));
              }
            } else {
              return resolve("Success");
            }
            break;
          case 1: {
            // Pakai baris stderr terakhir yang informatif (esptool/avrdude/openocd).
            const clean = errTail.replace(/\u001b\[[0-9;]*m/g, "");
            const last =
              clean
                .split(/\r?\n/)
                .map((l) => l.trim())
                .filter((l) => l && !/^Compressed |^Writing at /i.test(l))
                .pop() || "";
            return reject(new Error(last || "Upload failed"));
          }
        }
      });
    });
  }

  flashRealtimeFirmware() {
    const firmwarePath = path.join(
      this._arduinoPath,
      "../../firmwares/arduino",
      this._config.firmware,
    );
    // No read-back verify for the prebuilt realtime image: on Uno boards the ~27 KB write
    // completes, then the long read-back drops out part-way ("programmer is out of sync",
    // resp=0x00) and the flash is reported as failed. Sketch uploads still verify.
    return this.flash(firmwarePath, { skipVerify: true });
  }
}

module.exports = Arduino;
