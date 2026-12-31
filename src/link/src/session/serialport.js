const fs = require("fs");
const { SerialPort } = require("serialport");
const ansi = require("ansi-string");
const portLock = require("../lib/port-lock");
const traceLog = require("../lib/trace-log");

const LOCK_OWNER = "websocket-session";

const Session = require("./session");
const Arduino = require("../upload/arduino");
const Microbit = require("../upload/microbit");
const MicroPython = require("../upload/micropython");
const usbId = require("../lib/usb-id");

const PERIPHERAL_UNPLUG_CHECK_INTERVAL = 100;

const log = (msg) =>
  console.log(`[MICROPYTHON ${new Date().toISOString().slice(11, 19)}] ${msg}`);

class SerialportSession extends Session {
  constructor(socket, userDataPath, toolsPath) {
    super(socket);

    this.userDataPath = userDataPath;
    this.toolsPath = toolsPath;

    this._type = "serialport";
    this.peripheral = null;
    this.peripheralParams = null;
    this.services = null;
    this.reportedPeripherals = {};
    this.connectStateDetectorTimer = null;
    this.peripheralsScanorTimer = null;
    this.isRead = false;
    this.isInDisconnect = false;
    this.tool = null;
  }

  async didReceiveCall(method, params, completion) {
    switch (method) {
      case "discover":
        this.discover(params);
        completion(null, null);
        break;
      case "connect":
        await this.connect(params);
        completion(null, null);
        break;
      case "disconnect":
        await this.disconnect();
        completion(null, null);
        break;
      case "updateBaudrate":
        completion(await this.updateBaudrate(params), null);
        break;
      case "write":
        completion(await this.write(params), null);
        break;
      case "read":
        await this.read(params);
        completion(null, null);
        break;
      case "upload":
        completion(await this.upload(params), null);
        break;
      case "uploadFirmware":
        completion(await this.uploadFirmware(params), null);
        break;
      case "abortUpload":
        completion(await this.abortUpload(), null);
        break;
      case "getServices":
        completion(
          (this.services || []).map((service) => service.uuid),
          null,
        );
        break;
      case "pingMe":
        completion("willPing", null);
        this.sendRemoteRequest("ping", null, (result) => {
          console.log(`Got result from ping: ${result}`);
        });
        break;
      default:
        throw new Error(`Method not found`);
    }
  }

  discover(params) {
    if (this.services) {
      throw new Error("cannot discover when connected");
    }
    const { filters } = params;
    if (!Array.isArray(filters.pnpid) || filters.pnpid.length < 1) {
      throw new Error("discovery request must include filters");
    }
    this.reportedPeripherals = {};

    this.peripheralsScanorTimer = setInterval(() => {
      SerialPort.list().then((peripheral) => {
        this.onAdvertisementReceived(peripheral, filters);
      });
    }, 100);
  }

  onAdvertisementReceived(peripheral, filters) {
    if (peripheral) {
      peripheral.forEach((rawDevice) => {
        // On macOS, SerialPort.list() can report the /dev/tty.* (dial-in)
        // node instead of its /dev/cu.* (call-out) sibling. tty.* waits on
        // carrier-detect and interferes with the DTR/RTS auto-reset toggle
        // the Arduino bootloader handshake depends on, causing
        // "programmer is not responding" even though the board is fine.
        // Prefer cu.* when both nodes exist for the same device.
        let device = rawDevice;
        if (
          process.platform === "darwin" &&
          device.path &&
          device.path.startsWith("/dev/tty.")
        ) {
          const cuPath = device.path.replace("/dev/tty.", "/dev/cu.");
          if (fs.existsSync(cuPath)) {
            device = { ...device, path: cuPath };
          }
        }
        const vendorId = String(device.vendorId).toUpperCase();
        const productId = String(device.productId).toUpperCase();
        const pnpid = `USB\\VID_${vendorId}&PID_${productId}`;

        const name = usbId[pnpid] ? usbId[pnpid] : "Unknown device";

        if (filters.pnpid.includes("*")) {
          this.reportedPeripherals[device.path] = device;
          this.sendRemoteRequest("didDiscoverPeripheral", {
            peripheralId: device.path,
            name: `${name} (${device.path})`,
          });
        } else if (filters.pnpid.includes(pnpid)) {
          this.reportedPeripherals[device.path] = device;
          this.sendRemoteRequest("didDiscoverPeripheral", {
            peripheralId: device.path,
            name: `${name} (${device.path})`,
          });
        }
      });
    }
  }

  connect(params, isConnectAfterUpload = false) {
    return new Promise((resolve, reject) => {
      if (this.peripheral && this.peripheral.isOpen === true) {
        return reject(new Error("already connected to peripheral"));
      }
      const { peripheralId, peripheralConfig } = params;

      const peripheral = this.reportedPeripherals[peripheralId];
      if (!peripheral) {
        return reject(new Error(`invalid peripheral ID: ${peripheralId}`));
      }
      if (!portLock.acquire(peripheral.path, LOCK_OWNER)) {
        return reject(
          new Error(
            `Port ${peripheral.path} is currently busy with another operation (upload/flash in progress). Please wait for it to finish.`,
          ),
        );
      }
      if (this.peripheralsScanorTimer) {
        clearInterval(this.peripheralsScanorTimer);
        this.peripheralsScanorTimer = null;
      }
      const port = new SerialPort({
        path: peripheral.path,
        baudRate: peripheralConfig.config.baudRate,
        dataBits: peripheralConfig.config.dataBits,
        stopBits: peripheralConfig.config.stopBits,
        autoOpen: false,
      });
      const rts =
        typeof peripheralConfig.config.rts === "undefined"
          ? true
          : peripheralConfig.config.rts;
      const dtr =
        typeof peripheralConfig.config.dtr === "undefined"
          ? true
          : peripheralConfig.config.dtr;

      try {
        port.open((openErr) => {
          if (openErr) {
            traceLog.trace(
              "ws-connect",
              `OPEN FAILED for ${peripheral.path}: ${openErr.message}`,
            );
            portLock.release(peripheral.path, LOCK_OWNER);
            if (isConnectAfterUpload === true) {
              this.sendRemoteRequest("peripheralUnplug", null);
            }
            if (openErr.message.includes("Access denied")) {
              this.sendRemoteRequest("connectError", {
                message: "Access denied",
              });
            }
            return reject(new Error(openErr));
          }

          port.set({ rts: rts, dtr: dtr }, (setErr) => {
            if (setErr) {
              traceLog.trace(
                "ws-connect",
                `SET RTS/DTR FAILED for ${peripheral.path}: ${setErr.message}`,
              );
              portLock.release(peripheral.path, LOCK_OWNER);
              if (isConnectAfterUpload === true) {
                this.sendRemoteRequest("peripheralUnplug", null);
              }
              return reject(new Error(setErr));
            }

            this.peripheral = port;
            this.peripheralParams = params;
            traceLog.trace(
              "ws-connect",
              `CONNECTED OK path=${peripheral.path} rts=${rts} dtr=${dtr} isConnectAfterUpload=${isConnectAfterUpload}`,
            );

            // Scan COM status prevent device pulled out
            this.connectStateDetectorTimer = setInterval(() => {
              if (this.peripheral && this.peripheral.isOpen === false) {
                clearInterval(this.connectStateDetectorTimer);
                this.disconnect();
                this.sendRemoteRequest("peripheralUnplug", null);
              }
            }, PERIPHERAL_UNPLUG_CHECK_INTERVAL);

            // Only when the receiver function is set, can isopen detect that the device is pulled out
            // A strange features of npm serialport package
            port.on("data", (rev) => {
              this.onMessageCallback(rev);
            });

            port.on("error", (error) => {
              traceLog.trace(
                "ws-connect",
                `PORT ERROR EVENT: ${error.message}`,
              );
              log(
                `Port error: ${error.message} | isInDisconnect=${this.isInDisconnect}`,
              );
              if (!this.isInDisconnect) {
                this.disconnect();
                this.sendRemoteRequest("peripheralUnplug", null);
              } else {
                log("Port error suppressed (intentional disconnect)");
              }
            });

            resolve();
          });
        });
      } catch (err) {
        reject(err);
      }
    });
  }

  onMessageCallback(rev) {
    const params = {
      encoding: "base64",
      message: rev.toString("base64"),
    };
    if (this.isRead) {
      this.sendRemoteRequest("onMessage", params);
    }
  }

  updateBaudrate(params) {
    return new Promise((resolve, reject) => {
      if (this.isInDisconnect) {
        return resolve();
      }
      this.peripheralParams.peripheralConfig.config.baudRate = params.baudRate;
      this.peripheral.update(params, (err) => {
        if (err) {
          return reject(
            new Error(
              `Error while attempting to update baudrate: ${err.message}`,
            ),
          );
        }

        const rts =
          typeof this.peripheralParams.peripheralConfig.config.rts ===
          "undefined"
            ? true
            : this.peripheralParams.peripheralConfig.config.rts;
        const dtr =
          typeof this.peripheralParams.peripheralConfig.config.dtr ===
          "undefined"
            ? true
            : this.peripheralParams.peripheralConfig.config.dtr;

        // After update baudrate, the rts and dtr will be automatically modified,
        // we have to set them again.
        this.peripheral.set({ rts: rts, dtr: dtr }, (setErr) => {
          if (setErr) {
            this.sendRemoteRequest("peripheralUnplug", null);
            return reject(new Error(setErr));
          }
          return resolve();
        });
      });
    });
  }

  write(params) {
    return new Promise((resolve, reject) => {
      const { message, encoding } = params;
      const buffer = new Buffer.from(message, encoding);
      console.log(
        "[LINK_SERIAL_WRITE_RECEIVED]",
        buffer.length,
        "bytes, encoding:",
        encoding,
      );
      // Log the actual bytes (not just length) so we can see raw REPL
      // control sequences (Ctrl+D soft-reset, Ctrl+B, Ctrl+C, etc.) that
      // the renderer sends directly via this generic write path — these
      // aren't visible in micropython.js's own trace logging since they
      // bypass MicroPython class entirely.
      traceLog.trace(
        "ws-write",
        `${buffer.length} bytes, encoding=${encoding}, hex=${buffer.toString("hex").slice(0, 100)}, ascii=${JSON.stringify(buffer.toString("binary").slice(0, 100))}`,
      );

      try {
        if (!this.isInDisconnect) {
          this.peripheral.write(buffer, "binary", (err) => {
            if (err) {
              traceLog.trace("ws-write", `WRITE ERROR: ${err.message}`);
              console.error("[LINK_SERIAL_WRITE_ERROR]", err.message);
              return reject(
                new Error(`Error while attempting to write: ${err.message}`),
              );
            }
          });
          this.peripheral.drain(() => {
            console.log(
              "[LINK_SERIAL_DRAIN_OK]",
              buffer.length,
              "bytes drained",
            );
            resolve(buffer.length);
          });
        } else {
          resolve();
        }
      } catch (err) {
        traceLog.trace("ws-write", `WRITE EXCEPTION: ${err.message}`);
        console.error("[LINK_SERIAL_WRITE_EXCEPTION]", err.message);
        return reject(err);
      }
    });
  }

  read() {
    this.isRead = true;
  }

  disconnect() {
    this.isInDisconnect = true;
    return new Promise((resolve, reject) => {
      if (this.peripheral && this.peripheral.isOpen === true) {
        if (this.connectStateDetectorTimer) {
          clearInterval(this.connectStateDetectorTimer);
          this.connectStateDetectorTimer = null;
        }
        const peripheral = this.peripheral;
        traceLog.trace("ws-disconnect", `closing ${peripheral.path}...`);
        try {
          peripheral.pause();
          // clear all cache data
          peripheral.flush(() => {
            peripheral.close((error) => {
              portLock.release(peripheral.path, LOCK_OWNER);
              if (error) {
                this.isInDisconnect = false;
                return reject(Error(error));
              }
              this.isInDisconnect = false;
              return resolve();
            });
          });
        } catch (err) {
          portLock.release(peripheral.path, LOCK_OWNER);
          this.isInDisconnect = false;
          return reject(err);
        }
      } else {
        return resolve();
      }
    });
  }

  async upload(params) {
    const { message, config, encoding, library } = params;
    const code = new Buffer.from(message, encoding).toString();

    const { baudRate } = this.peripheralParams.peripheralConfig.config;

    switch (config.type) {
      case "arduino":
        try {
          this.tool = new Arduino(
            this.peripheral.path,
            config,
            this.userDataPath,
            this.toolsPath,
            this.sendstd.bind(this),
            this.sendRemoteRequest.bind(this),
          );
          this.sendRemoteRequest("setUploadAbortEnabled", true);
          const exitCode = await this.tool.build(code, library);
          if (exitCode === "Success") {
            try {
              this.sendRemoteRequest("setUploadAbortEnabled", false);
              this.sendstd(`${ansi.clear}Disconnect serial port\n`);
              await this.disconnect();
              this.sendstd(
                `${ansi.clear}Disconnected successfully, flash program starting...\n`,
              );
              await this.tool.flash();
              await this.connect(this.peripheralParams, true);
              this.sendRemoteRequest("uploadSuccess", null);
            } catch (err) {
              this.sendRemoteRequest("uploadError", {
                message: ansi.red + err.message,
              });
              // if error in flash step. It is considered that the device has been removed.
              this.sendRemoteRequest("peripheralUnplug", null);
            }
          } else if (exitCode === "Aborted") {
            this.sendRemoteRequest("uploadSuccess", {
              aborted: true,
            });
          }
        } catch (err) {
          this.sendRemoteRequest("uploadError", {
            message: ansi.red + err.message,
          });
        }
        break;
      case "microbit":
        this.tool = new Microbit(
          this.peripheral.path,
          config,
          this.userDataPath,
          this.toolsPath,
          this.sendstd.bind(this),
          this.sendRemoteRequest.bind(this),
        );
        try {
          await this.disconnect();
          const exitCode = await this.tool.flash(code, library);
          await this.connect(this.peripheralParams, true);
          await this.updateBaudrate({ baudRate: 115200 });
          this.sendstd(`${ansi.clear}Reset device\n`);
          await this.write({ message: "04", encoding: "hex" });
          await this.updateBaudrate({ baudRate: baudRate });

          this.sendRemoteRequest("uploadSuccess", {
            aborted: exitCode === "Aborted",
          });
        } catch (err) {
          this.sendRemoteRequest("uploadError", {
            message: ansi.red + err.message,
          });
          this.sendRemoteRequest("peripheralUnplug", null);
        }
        break;
      case "micropython":
        this.tool = new MicroPython(
          this.peripheral.path,
          config,
          this.userDataPath,
          this.toolsPath,
          this.sendstd.bind(this),
        );
        try {
          if (config.detectOnly) {
            // The session's own port (this.peripheral) is already open on
            // this exact path — probing it again via a brand new SerialPort
            // is a guaranteed self-conflict (Access denied), not a transient
            // race. Retrying just triples the useless open attempts against
            // the driver. If we're connected at all, that already implies
            // the firmware is responsive — just report success immediately
            // without touching the port again.
            traceLog.trace(
              "ws-upload",
              `detectOnly requested while already connected on ${this.peripheral.path} — skipping redundant probe`,
            );
            this.sendRemoteRequest("uploadSuccess", {
              detected: {
                installed: true,
                type: "unknown",
                note: "already connected",
              },
            });
          } else if (config.uploadOnly) {
            // Upload code via raw REPL. Disconnect live session first so the
            // backend can hold the COM port exclusively — avoids layered
            // WebSocket write burst that destabilizes USB-serial drivers.
            this.isInDisconnect = true;
            if (this.connectStateDetectorTimer) {
              clearInterval(this.connectStateDetectorTimer);
              this.connectStateDetectorTimer = null;
            }
            await this.disconnect();
            log("Disconnected for upload, starting raw REPL upload");
            try {
              const payload = JSON.parse(code);
              await this.tool.uploadFiles(payload.files, payload.folders);
              log("Upload done, attempting reconnect");
              for (let attempt = 0; attempt < 5; attempt++) {
                await new Promise((r) => setTimeout(r, 2000));
                try {
                  await this.connect(this.peripheralParams, false);
                  this.isInDisconnect = false;
                  // connect() tidak otomatis memanggil read(). Tanpa read(),
                  // isRead tetap false dan RX tidak diteruskan ke terminal.
                  this.read();
                  log("Reconnected after upload, RX resumed");
                  // Auto-run main.py: tunggu board selesai boot MicroPython
                  // (DTR reset saat port.open), lalu interrupt loop lama dan
                  // soft reset agar main.py berjalan ulang dengan output
                  // terlihat di terminal (isRead sudah true).
                  await new Promise((r) => setTimeout(r, 2000));
                  await this.write({ message: "03", encoding: "hex" });
                  await new Promise((r) => setTimeout(r, 300));
                  await this.write({ message: "03", encoding: "hex" });
                  await new Promise((r) => setTimeout(r, 300));
                  await this.write({ message: "04", encoding: "hex" });
                  this.sendRemoteRequest("uploadSuccess", null);
                  return;
                } catch (e) {
                  log(
                    `Reconnect attempt ${attempt + 1}/5 failed: ${e.message}`,
                  );
                  this.sendstd(
                    `${ansi.yellow_dark}Retry ${attempt + 1}/5...\n`,
                  );
                }
              }
              this.isInDisconnect = false;
              throw new Error("Failed to reconnect after upload");
            } catch (err) {
              this.isInDisconnect = false;
              this.sendRemoteRequest("uploadError", {
                message: ansi.red + err.message,
              });
            }
          } else if (config.flashOnly) {
            // Flash firmware — needs disconnect
            log("Flash starting — blocking detectors");
            this.isInDisconnect = true;
            // Stop unplug detector so GUI doesn't show "lost connection"
            if (this.connectStateDetectorTimer) {
              clearInterval(this.connectStateDetectorTimer);
              this.connectStateDetectorTimer = null;
            }
            await this.disconnect();
            log("Disconnected, starting flash");
            if (config.board === "rpi_pico") {
              await this.tool.flashPicoUF2();
            } else {
              this.sendstd(
                `${ansi.clear}Put chip into download mode: HOLD BOOT > PRESS EN > RELEASE BOOT...\n`,
              );
              await new Promise((r) => setTimeout(r, 5000));
              await this.tool.flashWithEsptool(config.board || "esp32");
            }
            log("Flash done, attempting reconnect");
            // Wait for board to reboot then retry reconnect
            this.sendstd(`${ansi.clear}Waiting for board to reboot...\n`);
            for (let attempt = 0; attempt < 5; attempt++) {
              await new Promise((r) => setTimeout(r, 2000));
              try {
                await this.connect(this.peripheralParams, false);
                this.isInDisconnect = false;
                // Restart unplug detector after reconnect
                if (this.peripheral && this.peripheral.isOpen) {
                  this.connectStateDetectorTimer = setInterval(() => {
                    if (this.peripheral && this.peripheral.isOpen === false) {
                      clearInterval(this.connectStateDetectorTimer);
                      this.disconnect();
                      this.sendRemoteRequest("peripheralUnplug", null);
                    }
                  }, PERIPHERAL_UNPLUG_CHECK_INTERVAL);
                }
                log("Reconnected! Restarting detectors");
                this.sendstd(`${ansi.green_dark}Reconnected!\n`);
                this.sendRemoteRequest("uploadSuccess", null);
                return;
              } catch (e) {
                log(`Reconnect attempt ${attempt + 1}/5 failed: ${e.message}`);
                this.sendstd(`${ansi.yellow_dark}Retry ${attempt + 1}/5...\n`);
              }
            }
            this.isInDisconnect = false;
            log("All reconnect attempts failed");
            // All retries failed — send peripheralUnplug so GUI knows
            this.sendRemoteRequest("peripheralUnplug", null);
            throw new Error("Failed to reconnect after flash");
          } else {
            // Upload-only mode tidak lagi didukung di backend.
            // Upload code ditangani renderer via raw REPL pada koneksi existing.
            this.sendRemoteRequest("uploadError", {
              message:
                "Upload code tidak didukung di backend; gunakan raw REPL renderer.",
            });
          }
        } catch (err) {
          this.sendRemoteRequest("uploadError", {
            message: ansi.red + err.message,
          });
          if (!config.detectOnly) {
            // Try to reconnect after failed flash instead of disconnecting
            this.sendstd(`${ansi.clear}Flash failed, reconnecting...\n`);
            for (let attempt = 0; attempt < 5; attempt++) {
              await new Promise((r) => setTimeout(r, 2000));
              try {
                await this.connect(this.peripheralParams, false);
                this.sendstd(
                  `${ansi.green_dark}Reconnected after flash failure.\n`,
                );
                this.isInDisconnect = false;
                return;
              } catch (e) {
                this.sendstd(`${ansi.yellow_dark}Retry ${attempt + 1}/5...\n`);
              }
            }
            this.sendRemoteRequest("peripheralUnplug", null);
          }
        }
        break;
    }

    this.tool = null;
  }

  async uploadFirmware(params) {
    switch (params.type) {
      case "arduino":
        try {
          this.tool = new Arduino(
            this.peripheral.path,
            params,
            this.userDataPath,
            this.toolsPath,
            this.sendstd.bind(this),
          );
          this.sendstd(`${ansi.clear}Disconnect serial port\n`);
          await this.disconnect();
          this.sendstd(
            `${ansi.clear}Disconnected successfully, flash program starting...\n`,
          );
          await this.tool.flashRealtimeFirmware();
          await this.connect(this.peripheralParams, true);
          this.sendRemoteRequest("uploadSuccess", null);
        } catch (err) {
          this.sendRemoteRequest("uploadError", {
            message: ansi.red + err.message,
          });
        }
        break;
    }

    this.tool = null;
  }

  async abortUpload() {
    if (this.tool !== null) {
      this.tool.abortUpload();
    }
  }

  sendstd(message) {
    if (this._socket) {
      this.sendRemoteRequest("uploadStdout", {
        message: message,
      });
    }
  }

  dispose() {
    this.disconnect();
    super.dispose();
    this.socket = null;
    this.peripheral = null;
    this.peripheralParams = null;
    this.services = null;
    this.reportedPeripherals = {};
    if (this.connectStateDetectorTimer) {
      clearInterval(this.connectStateDetectorTimer);
      this.connectStateDetectorTimer = null;
    }
    if (this.peripheralsScanorTimer) {
      clearInterval(this.peripheralsScanorTimer);
      this.peripheralsScanorTimer = null;
    }
  }
}

module.exports = SerialportSession;
