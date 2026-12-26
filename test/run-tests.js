const { spawnSync } = require("child_process");
const path = require("path");
const fs = require("fs");

const ROOT = path.join(__dirname, "..");
const MOCHA = path.join(ROOT, "node_modules", "mocha", "bin", "mocha");

console.log("=== nomopro-desktop test suite ===\n");
let exitCode = 0;

// 1. Basic module exports validation (can't require Electron modules from plain Node)
console.log("--- Module export validation ---");
try {
  // We can test pure Node modules (no Electron dependency)
  const ipc = require("../src/main/ipc");
  const logger = require("../src/main/logger");
  const sync = require("../src/main/sync");

  require("assert").equal(typeof ipc.registerIpc, "function");
  require("assert").equal(typeof logger.info, "function");
  require("assert").equal(typeof logger.warn, "function");
  require("assert").equal(typeof logger.error, "function");
  require("assert").equal(typeof sync.syncLibrary, "function");
  require("assert").equal(typeof sync.syncGui, "function");
  require("assert").equal(typeof sync.syncLink, "function");

  // Verify new IPC file storage handlers are registered in ipc.js
  const ipcSource = fs.readFileSync(path.join(ROOT, "src/main/ipc.js"), "utf8");
  require("assert").ok(
    ipcSource.includes("file-storage-save"),
    "ipc.js must register file-storage-save handler",
  );
  require("assert").ok(
    ipcSource.includes("file-storage-read"),
    "ipc.js must register file-storage-read handler",
  );
  require("assert").ok(
    ipcSource.includes("file-storage-list"),
    "ipc.js must register file-storage-list handler",
  );
  require("assert").ok(
    ipcSource.includes("file-storage-delete"),
    "ipc.js must register file-storage-delete handler",
  );
  require("assert").ok(
    ipcSource.includes("getDefaultStorageDir"),
    "ipc.js must define getDefaultStorageDir",
  );
  require("assert").ok(
    ipcSource.includes("Documents/OpenBlock"),
    "ipc.js must use Documents/OpenBlock path",
  );

  // Verify main.js has the critical fixes
  const mainSource = fs.readFileSync(path.join(ROOT, "main.js"), "utf8");
  require("assert").ok(
    mainSource.includes("getPythonCandidates"),
    "main.js must use getPythonCandidates",
  );
  require("assert").ok(
    mainSource.includes("PYTHON_EXECUTION_TIMEOUT_MS"),
    "main.js must have timeout guard",
  );
  require("assert").ok(
    mainSource.includes("proc.on(\"error\"") || mainSource.includes("proc.on('error'"),
    "main.js must have error handler for spawn",
  );
  require("assert").ok(
    mainSource.includes("Python health check"),
    "main.js must have health check",
  );

  // Verify main.js registers the persistent Python session IPC channels
  require("assert").ok(
    mainSource.includes("nomopro-python-start-persistent"),
    "main.js must register nomopro-python-start-persistent handler",
  );
  require("assert").ok(
    mainSource.includes("nomopro-python-persistent-write-stdin"),
    "main.js must register nomopro-python-persistent-write-stdin handler",
  );
  require("assert").ok(
    mainSource.includes("nomopro-python-persistent-stop"),
    "main.js must register nomopro-python-persistent-stop handler",
  );
  {
    // Writes sent while the interpreters are probed must be queued, not answered "no-session".
    const start = mainSource.indexOf('"nomopro-python-start-persistent"');
    const registered = mainSource.indexOf("persistentPythonSessions.set(sessionId, session)", start);
    const firstAwait = mainSource.indexOf("await ", start);
    require("assert").ok(
      registered > start && registered < firstAwait,
      "a persistent Python session must be registered before the first await",
    );
  }
  require("assert").ok(
    mainSource.includes("nomopro-python-version"),
    "main.js must register nomopro-python-version handler",
  );
  // `npm run start:gui`: an unpackaged app can load the installed src/gui (file://) instead of
  // the GUI dev server, and never a packaged one by accident.
  require("assert").ok(
    /USE_LOCAL_GUI\s*=\s*!app\.isPackaged\s*&&\s*process\.argv\.includes\("--local-gui"\)/.test(mainSource),
    "main.js must gate --local-gui on !app.isPackaged",
  );
  require("assert").ok(
    /if \(app\.isPackaged \|\| USE_LOCAL_GUI\)[\s\S]{0,200}loadFile\(path\.join\(__dirname, "\/src\/gui\/index\.html"\)\)/.test(mainSource),
    "main.js must loadFile src/gui when packaged or --local-gui",
  );
  require("assert").strictEqual(
    JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).scripts["start:gui"],
    "electron . --local-gui",
    "package.json must have the start:gui script",
  );

  // Security: certificate errors are never ignored, and Python only runs for the IDE's own page.
  require("assert").ok(
    !mainSource.includes("ignore-certificate-errors"),
    "main.js must not ignore certificate errors",
  );
  require("assert").ok(
    !/ipcMain\.(handle|on)\(\s*"(nomopro-python|get-python)/.test(mainSource),
    "main.js must register Python handlers with ideIpc",
  );
  for (const f of ["pip-manager", "project-deps", "safe-install", "diagnostic-bundle", "offline-cache", "recovery-mode", "nlp"]) {
    require("assert").ok(
      /const ipcMain = require\("\.\/ide-frame"\)\.ideIpcMain\(\)/.test(fs.readFileSync(path.join(ROOT, `src/main/${f}.js`), "utf8")),
      `src/main/${f}.js must use the guarded ipcMain`,
    );
  }

  // Nomo Sim standalone window: the four IPC channels, lang validation, the bundled page,
  // and the Leave/Stay dialog for unsaved changes.
  for (const ch of ["nomosim-open", "nomosim-back", "nomosim-file-open", "nomosim-file-save"]) {
    require("assert").ok(
      mainSource.includes(`"${ch}"`),
      `main.js must register the ${ch} channel`,
    );
  }
  require("assert").ok(
    mainSource.includes("isMainFrameSender(event, win)") &&
      (mainSource.match(/fromMainWindow\(event\)/g) || []).length >= 4,
    "main.js nomosim handlers must all check the sender is the main frame",
  );
  require("assert").ok(
    mainSource.includes("swallowAbortedNav(loadInitialPage({ direct: true }))"),
    "main.js nomosim-back must load directly and tolerate an aborted navigation",
  );
  require("assert").ok(
    mainSource.includes("nomokit-sim/index.html"),
    "main.js nomosim-open must load nomokit-sim/index.html",
  );
  require("assert").ok(
    /lang === "id" \? "id" : "en"/.test(mainSource),
    "main.js nomosim-open must validate lang to en|id",
  );
  require("assert").ok(
    /will-prevent-unload[\s\S]{0,600}buttons: \["Keluar", "Batal"\],\s*defaultId: 1/.test(mainSource),
    "main.js must show the Keluar/Batal dialog (default Batal) on will-prevent-unload",
  );

  // Verify preload.js has the right API contracts
  const preloadSource = fs.readFileSync(path.join(ROOT, "preload.js"), "utf8");
  require("assert").ok(
    preloadSource.includes("platformInfo"),
    "preload.js must expose platformInfo",
  );
  require("assert").ok(
    preloadSource.includes("nomoproDesktopPython"),
    "preload.js must expose nomoproDesktopPython",
  );
  require("assert").ok(
    /nomoSim:\s*\{[\s\S]*?open:[\s\S]*?backToMenu:[\s\S]*?openFile:[\s\S]*?saveFile:/.test(preloadSource),
    "preload.js must expose nomoSim.open/backToMenu/openFile/saveFile",
  );
  require("assert").ok(
    preloadSource.includes("fileStorage"),
    "preload.js must expose fileStorage API",
  );
  require("assert").ok(
    preloadSource.includes("startPersistent"),
    "preload.js must expose nomoproDesktopPython.startPersistent",
  );
  require("assert").ok(
    preloadSource.includes("getVersion"),
    "preload.js must expose nomoproDesktopPython.getVersion",
  );

  console.log("  ✓ All module exports and source contracts verified");
} catch (e) {
  console.error("  ✗ Validation failed:", e.message);
  exitCode = 1;
}

// 2. Unit tests: Python runner
console.log("\n--- Python runner unit tests ---");
if (fs.existsSync(MOCHA)) {
  const pyResult = spawnSync(
    process.execPath,
    [MOCHA, path.join(__dirname, "unit", "python-runner.test.js")],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      cwd: ROOT,
    },
  );
  if (pyResult.status === 0) {
    console.log(pyResult.stdout
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => "  " + l)
      .join("\n"));
  } else {
    console.error(pyResult.stdout);
    console.error(pyResult.stderr);
    exitCode = 1;
  }
} else {
  console.log("  ⚠ mocha not found, skipping Python runner tests");
}

// 3. Unit tests: File storage
console.log("\n--- File storage unit tests ---");
if (fs.existsSync(MOCHA)) {
  const stResult = spawnSync(
    process.execPath,
    [MOCHA, path.join(__dirname, "unit", "file-storage.test.js")],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      cwd: ROOT,
    },
  );
  if (stResult.status === 0) {
    console.log(stResult.stdout
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => "  " + l)
      .join("\n"));
  } else {
    console.error(stResult.stdout);
    console.error(stResult.stderr);
    exitCode = 1;
  }
} else {
  console.log("  ⚠ mocha not found, skipping file storage tests");
}

// Unit tests: anonymous usage ping
console.log("\n--- Usage ping unit tests ---");
if (fs.existsSync(MOCHA)) {
  const pingResult = spawnSync(
    process.execPath,
    [MOCHA, path.join(__dirname, "unit", "usage-ping.test.js")],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], cwd: ROOT },
  );
  if (pingResult.status === 0) {
    console.log(pingResult.stdout
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => "  " + l)
      .join("\n"));
  } else {
    console.error(pingResult.stdout);
    console.error(pingResult.stderr);
    exitCode = 1;
  }
} else {
  console.log("  ⚠ mocha not found, skipping usage ping tests");
}

// Unit tests: main-process auth
console.log("\n--- Auth unit tests ---");
if (fs.existsSync(MOCHA)) {
  const authResult = spawnSync(
    process.execPath,
    [MOCHA, path.join(__dirname, "unit", "auth.test.js"), path.join(__dirname, "unit", "auth-window.test.js"), path.join(__dirname, "unit", "auth-ipc.test.js"), path.join(__dirname, "unit", "socket.test.js")],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], cwd: ROOT },
  );
  if (authResult.status === 0) {
    console.log(authResult.stdout
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => "  " + l)
      .join("\n"));
  } else {
    console.error(authResult.stdout);
    console.error(authResult.stderr);
    exitCode = 1;
  }
} else {
  console.log("  ⚠ mocha not found, skipping auth tests");
}

// 4. Unit tests: Pip manager
console.log("\n--- Pip manager unit tests ---");
if (fs.existsSync(MOCHA)) {
  const pipResult = spawnSync(
    process.execPath,
    [MOCHA, path.join(__dirname, "unit", "pip-manager.test.js")],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      cwd: ROOT,
    },
  );
  if (pipResult.status === 0) {
    console.log(pipResult.stdout
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => "  " + l)
      .join("\n"));
  } else {
    console.error(pipResult.stdout);
    console.error(pipResult.stderr);
    exitCode = 1;
  }
} else {
  console.log("  ⚠ mocha not found, skipping pip manager tests");
}

// 4b. Unit tests: Python stdin guard (EPIPE crash regression)
console.log("\n--- Python stdin guard unit tests ---");
if (fs.existsSync(MOCHA)) {
  const stdinResult = spawnSync(
    process.execPath,
    [MOCHA, path.join(__dirname, "unit", "python-stdin.test.js")],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      cwd: ROOT,
    },
  );
  if (stdinResult.status === 0) {
    console.log(stdinResult.stdout
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => "  " + l)
      .join("\n"));
  } else {
    console.error(stdinResult.stdout);
    console.error(stdinResult.stderr);
    exitCode = 1;
  }
} else {
  console.log("  ⚠ mocha not found, skipping Python stdin guard tests");
}

// 4c. Unit tests: Nomo Sim simBuild/simSupported RPC
console.log("\n--- Nomo Sim simBuild unit tests ---");
if (fs.existsSync(MOCHA)) {
  const simResult = spawnSync(
    process.execPath,
    [MOCHA, path.join(__dirname, "unit", "cpp-sim-build.test.js"), path.join(__dirname, "unit", "compiled-files.test.js")],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      cwd: ROOT,
    },
  );
  if (simResult.status === 0) {
    console.log(simResult.stdout
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => "  " + l)
      .join("\n"));
  } else {
    console.error(simResult.stdout);
    console.error(simResult.stderr);
    exitCode = 1;
  }
} else {
  console.log("  ⚠ mocha not found, skipping Nomo Sim simBuild tests");
}

// 4d. Unit tests: Nomo Sim project file helpers
console.log("\n--- Nomo Sim project files unit tests ---");
if (fs.existsSync(MOCHA)) {
  const filesResult = spawnSync(
    process.execPath,
    [MOCHA, path.join(__dirname, "unit", "nomosim-files.test.js"), path.join(__dirname, "unit", "nomosim-net.test.js"), path.join(__dirname, "unit", "who-may-connect.test.js")],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      cwd: ROOT,
    },
  );
  if (filesResult.status === 0) {
    console.log(filesResult.stdout
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => "  " + l)
      .join("\n"));
  } else {
    console.error(filesResult.stdout);
    console.error(filesResult.stderr);
    exitCode = 1;
  }
} else {
  console.log("  ⚠ mocha not found, skipping Nomo Sim project files tests");
}

// 4e. Unit tests: who may use the link server, the Python bridges and new windows; what may be compiled
console.log("\n--- Security unit tests ---");
if (fs.existsSync(MOCHA)) {
  const secResult = spawnSync(
    process.execPath,
    [MOCHA, ...["who-may-connect", "ide-frame", "new-windows", "sketch-input", "nlp-scripts"].map((n) => path.join(__dirname, "unit", n + ".test.js"))],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], cwd: ROOT },
  );
  if (secResult.status === 0) {
    console.log(secResult.stdout
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => "  " + l)
      .join("\n"));
  } else {
    console.error(secResult.stdout);
    console.error(secResult.stderr);
    exitCode = 1;
  }
} else {
  console.log("  ⚠ mocha not found, skipping security tests");
}

// 5. Source contract validation for pip
console.log("\n--- Pip source contract validation ---");
try {
  const pipSource = fs.readFileSync(path.join(ROOT, "src/main/pip-manager.js"), "utf8");
  require("assert").ok(
    pipSource.includes("registerPipHandlers"),
    "pip-manager.js must export registerPipHandlers",
  );
  require("assert").ok(
    pipSource.includes("pip-install"),
    "pip-manager.js must register pip-install handler",
  );
  require("assert").ok(
    pipSource.includes("pip-uninstall"),
    "pip-manager.js must register pip-uninstall handler",
  );
  require("assert").ok(
    pipSource.includes("pip-list"),
    "pip-manager.js must register pip-list handler",
  );
  require("assert").ok(
    pipSource.includes("pip-cache-info"),
    "pip-manager.js must register pip-cache-info handler",
  );
  require("assert").ok(
    pipSource.includes("python-env"),
    "pip-manager.js must use python-env directory for venv",
  );

  const preloadSource = fs.readFileSync(path.join(ROOT, "preload.js"), "utf8");
  require("assert").ok(
    preloadSource.includes("pip:") || preloadSource.includes("pip."),
    "preload.js must expose pip API",
  );
  require("assert").ok(
    preloadSource.includes("pip-install"),
    "preload.js must call pip-install IPC",
  );
  require("assert").ok(
    preloadSource.includes("pip-uninstall"),
    "preload.js must call pip-uninstall IPC",
  );
  require("assert").ok(
    preloadSource.includes("pip-list"),
    "preload.js must call pip-list IPC",
  );
  require("assert").ok(
    preloadSource.includes("pip-cache"),
    "preload.js must call pip-cache IPC",
  );
  require("assert").ok(
    preloadSource.includes("pip-ensure-venv"),
    "preload.js must call pip-ensure-venv IPC",
  );
  require("assert").ok(
    preloadSource.includes("onProgress"),
    "preload.js must expose pip onProgress listener",
  );

  const mainSource = fs.readFileSync(path.join(ROOT, "main.js"), "utf8");
  require("assert").ok(
    mainSource.includes("registerPipHandlers"),
    "main.js must register pip handlers",
  );

  console.log("  ✓ All pip source contracts verified");
} catch (e) {
  console.error("  ✗ Pip contract validation failed:", e.message);
  exitCode = 1;
}

// Login pop-up + electronAPI.auth static checks
console.log("\n--- Login window / auth bridge checks ---");
try {
  const assert = require("assert");
  const rd = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
  const pre = rd("preload.js");
  const authBlock = pre.slice(pre.indexOf("auth: {"));
  for (const m of ["getSession", "login", "logout", "getKits", "onChange"]) {
    assert.ok(authBlock.includes(m + ":"), "preload.js electronAPI.auth must expose " + m);
  }
  assert.ok(pre.includes("auth:changed"), "preload.js must listen to auth:changed");
  assert.ok(rd("preload-auth.js").includes("'https://nomo-kit.com'") || rd("preload-auth.js").includes('"https://nomo-kit.com"'), "preload-auth.js must check the nomo-kit.com origin");
  const win = rd("src/main/auth-window.js");
  assert.ok(win.includes("setWindowOpenHandler"), "auth-window.js must use setWindowOpenHandler");
  assert.ok(win.includes("contextIsolation: true"), "auth-window.js must set contextIsolation: true");
  assert.ok(win.includes("partition: LOGIN_PARTITION") && /LOGIN_PARTITION = "nomokit-login"/.test(win), "auth-window.js must use the non-persistent nomokit-login partition");
  assert.ok(win.includes("clearStorageData()"), "auth-window.js clearLoginSession must clear the login partition");
  assert.ok(rd("src/main/auth-instance.js").includes("onLogout: clearLoginSession"), "auth-instance.js must clear the login session on logout");
  assert.equal(typeof require("../src/main/auth-ipc").registerAuthIpc, "function");
  // Start-up: IDE always loads, login optional, no page navigation from socket/ipc
  const mainSrc = rd("main.js");
  const sockSrc = rd("src/main/socket.js");
  const ipcSrc = rd("src/main/ipc.js");
  const menuSrc = rd("src/main/menu.js");
  assert.ok(!mainSrc.includes("src/auth/index.html"), "main.js must not reference src/auth/index.html");
  assert.ok(!sockSrc.includes("src/auth/index.html"), "socket.js must not reference src/auth/index.html");
  assert.ok(!sockSrc.includes("loadFile("), "socket.js must not call loadFile(");
  assert.ok(!sockSrc.includes("app.relaunch"), "socket.js must not call app.relaunch");
  assert.ok(!ipcSrc.includes("src/auth/index.html"), "ipc.js must not reference src/auth/index.html");
  assert.ok(!ipcSrc.includes('ipcMain.on("login"'), "ipc.js must not handle the old login IPC");
  assert.equal((ipcSrc.match(/if \(!fromApp\(event\)\)/g) || []).length, 3, "ipc.js legacy getUserData (on + handle) and logout must be sender-guarded");
  assert.ok(!mainSrc.includes('io("http://'), "main.js must not open its own socket");
  assert.ok(mainSrc.includes("src/gui/index.html"), "main.js must load src/gui/index.html");
  assert.ok(!/token\.token\s*===\s*undefined/.test(mainSrc), "main.js must not gate the first page on a token");
  assert.ok(mainSrc.includes("registerAuthIpc") && mainSrc.includes("setAuthParentWindow") && mainSrc.includes("getAuth().start()"), "main.js must wire auth ipc, parent window and start()");
  assert.ok(menuSrc.includes('"Login"') && menuSrc.includes('"Keluar"'), "menu.js must contain Login and Keluar");
  assert.ok(!menuSrc.includes("Sign Out"), "menu.js must not contain Sign Out");
  assert.ok(menuSrc.includes("onChange"), "menu.js must rebuild on auth onChange");
  assert.ok(!fs.existsSync(path.join(ROOT, "src/auth")), "src/auth must be deleted");
  console.log("  ✓ Login window / auth bridge checks passed");
} catch (e) {
  console.error("  ✗ Login window / auth bridge checks failed:", e.message);
  exitCode = 1;
}

// Upload components: firmware manifest in sync with src/link/firmwares, checker loads
console.log("\n--- Upload components checks ---");
try {
  const r = spawnSync(
    process.execPath,
    [path.join(ROOT, "scripts", "firmware-manifest.js"), "--check"],
    { encoding: "utf8", cwd: ROOT },
  );
  require("assert").equal(r.status, 0, (r.stderr || r.stdout).trim());
  const components = require("../src/main/components");
  require("assert").equal(typeof components.checkComponents, "function");
  require("assert").equal(typeof components.repairComponents, "function");
  require("assert").deepEqual(
    components.badFirmware(ROOT).map((f) => f.path),
    [],
    "every manifest firmware must be present and match",
  );
  require("assert").ok(
    fs.readFileSync(path.join(ROOT, "src/main/menu.js"), "utf8").includes(
      "checkUploadComponents",
    ),
    "menu.js must offer Check Upload Components",
  );
  console.log("  \u2713 Upload components checks passed");
} catch (e) {
  console.error("  \u2717 Upload components checks failed:", e.message);
  exitCode = 1;
}

// 6. Check bundled Python (smoke)
console.log("\n--- Bundled Python check ---");
const pyResult = spawnSync(
  process.execPath,
  [path.join(__dirname, "smoke", "check_bundled_python.js")],
  {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    cwd: ROOT,
  },
);
if (pyResult.status === 0) {
  console.log("  ✓ Bundled Python check passed");
} else {
  console.log("  ⚠ Python check non-fatal (system python may not be available):");
  const out = (pyResult.stderr || pyResult.stdout || "unknown").trim();
  if (out) {
    console.log("    " + out.split("\n").join("\n    "));
  }
}

console.log("\n=== All tests completed" + (exitCode ? " (with failures)" : " (all passed)") + " ===");
process.exit(exitCode);