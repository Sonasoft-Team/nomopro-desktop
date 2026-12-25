// Runs the real app (main.js, preload.js, link server, the installed src/gui) and checks from inside its
// pages who can reach Python, the link server and new windows. Needs `npm run fetch:gui` and port 20111.
//   npm run test:electron
// Uses its own user data folder, skips update checks, and cancels every request that leaves this computer.
const { app, BrowserWindow, session, shell } = require("electron");
const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");
const WebSocket = require("ws");

const ROOT = path.join(__dirname, "..", "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "nomokit-security-"));
app.setPath("userData", path.join(TMP, "user"));
process.argv.push("--local-gui");
const configFile = path.join(ROOT, "src/link/tools/Arduino/arduino-cli.yaml"); // the app rewrites it
const config = fs.existsSync(configFile) ? fs.readFileSync(configFile) : null;

const none = async () => {};
const syncFile = require.resolve("../../src/main/sync");
require.cache[syncFile] = { id: syncFile, filename: syncFile, loaded: true, exports: { syncLibrary: none, syncGui: none, syncLink: none, updateLibraries: none } };
const opened = [];
shell.openExternal = async (url) => { opened.push(url); };

const url = (...p) => pathToFileURL(path.join(...p)).href;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, f, ms = 60000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(100)) { const r = await f(); if (r) return r; }
  throw new Error("timeout: " + what);
}
const js = (frame, code) => frame.executeJavaScript(code, true);
const connect = (frame, route) => js(frame, `new Promise((r) => { const w = new WebSocket("ws://127.0.0.1:20111/openblock/${route}"); w.onopen = () => { w.close(); r("open"); }; w.onerror = () => r("refused"); })`);

let failed = 0;
async function check(name, f) {
  try { await f(); console.log("  ✓ " + name); } catch (e) { failed++; console.error("  ✗ " + name + ": " + ((e && e.message) || e)); }
}

async function run() {
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest((d, answer) => {
    answer({ cancel: !/^(file|devtools|blob|data|chrome-extension):|^(http|ws):\/\/127\.0\.0\.1[:/]/.test(d.url) });
  });
  const win = await until("window", () => BrowserWindow.getAllWindows()[0]);
  const top = () => win.webContents.mainFrame;
  await until("the IDE", () => top().url.includes("/src/gui/index.html") && !win.webContents.isLoadingMainFrame());
  win.webContents.closeDevTools();
  await until("the link server", () => fetch("http://127.0.0.1:20111/").then((r) => r.text()).then((t) => t === "openblock-link-server", () => false));

  const other = http.createServer((_, res) => { res.setHeader("content-type", "text/html"); res.end("<p>site"); });
  await new Promise((r) => other.listen(0, "127.0.0.1", r));
  fs.writeFileSync(path.join(TMP, "saved.html"), "<p>saved");
  const add = async (name, src, attr = "") => {
    await js(top(), `new Promise((r) => { const f = document.createElement("iframe"); f.name = ${JSON.stringify(name)}; ${attr} f.onload = () => r(); f.src = ${JSON.stringify(src)}; document.body.append(f); })`);
    return until(name, () => top().framesInSubtree.find((f) => f.name === name));
  };
  const frames = {
    jr: await add("jr", url(ROOT, "nomokitjr/index.html")),
    cpp: await add("cpp", url(ROOT, "src/gui/nomokit-cpp/index.html")),
    ml: await add("ml", url(ROOT, "src/gui/nomokit-ml/index.html")),
  };
  const sandboxed = await add("sandboxed", url(ROOT, "nomokitjr/index.html"), `f.sandbox = "allow-scripts";`);
  const saved = await add("saved", url(TMP, "saved.html"));
  const site = await add("site", `http://127.0.0.1:${other.address().port}/`);
  const PY = `[typeof window.nomoproDesktopPython, typeof window.electronAPI?.pip, typeof window.electronAPI?.nlp, typeof window.electronAPI?.getPythonCandidates].join()`;

  await check("the IDE page has the Python bridges, without runInVenv", async () => {
    assert.strictEqual(await js(top(), PY), "object,object,object,function");
    assert.strictEqual(await js(top(), "typeof electronAPI.pip.runInVenv"), "undefined");
  });
  await check("the IDE page can run Python", async () => {
    const r = await js(top(), `nomoproDesktopPython.runPythonCode("print(6*7)")`);
    assert.match(r.stdout, /42/);
    assert.ok((await js(top(), "nomoproDesktopPython.getVersion()")).python);
  });
  await check("no embedded page gets them, and Jr, ML and C++ keep the login bridge", async () => {
    for (const [name, f] of Object.entries({ ...frames, sandboxed, saved, site })) assert.strictEqual(await js(f, PY), "undefined,undefined,undefined,undefined", name);
    for (const [name, f] of Object.entries(frames)) assert.strictEqual(await js(f, "typeof electronAPI.auth.getSession"), "function", name);
  });
  await check("ML still reaches Python through the IDE", async () => {
    const own = await until("the IDE's ML frame", () => top().frames.find((f) => f.url.includes("nomokit-ml") && f.name !== "ml"));
    await until("ML loaded", () => js(own, "document.readyState === 'complete'"));
    const reply = await js(own, `new Promise((r) => { addEventListener("message", (e) => { if (e.data?.type === "nomokit-ml:desktop-ready") r(e.data.capabilities); }); parent.postMessage({ type: "nomokit-ml:hello" }, "*"); setTimeout(() => r(null), 10000); })`);
    assert.strictEqual(reply && reply.available, true);
  });
  await check("the app's pages reach the link server", async () => {
    assert.deepStrictEqual(await Promise.all([connect(top(), "serialport"), connect(frames.jr, "serialport"), connect(frames.cpp, "cpp")]), ["open", "open", "open"]);
  });
  await check("sandboxed frames, saved files and other sites do not", async () => {
    for (const f of [sandboxed, saved, site]) for (const route of ["cpp", "serialport"]) assert.strictEqual(await connect(f, route), "refused", f.name + " " + route);
  });
  await check("an origin alone is not enough from outside; the website keeps serial", async () => {
    const attempt = (origin, route) => new Promise((r) => { const w = new WebSocket("ws://127.0.0.1:20111/openblock/" + route, { origin }); w.on("open", () => { w.close(); r("open"); }); w.on("error", () => r("refused")); });
    for (const origin of ["null", "file://", "https://evil.example"]) for (const route of ["cpp", "serialport"]) assert.strictEqual(await attempt(origin, route), "refused", origin + " " + route);
    assert.deepStrictEqual([await attempt("https://nomo-kit.com", "serialport"), await attempt("https://nomo-kit.com", "cpp")], ["open", "refused"]);
  });
  await check("links open in the browser", async () => {
    assert.strictEqual(await js(top(), `window.open("https://nomo-kit.com/help", "_blank") === null`), true);
    await js(frames.jr, `{ const a = document.createElement("a"); a.href = "https://nomo-kit.com/jr"; a.target = "_blank"; document.body.append(a); a.click(); }`);
    await js(top(), `window.open("file:///etc/hosts") === null`);
    await wait(300);
    assert.deepStrictEqual(opened, ["https://nomo-kit.com/help", "https://nomo-kit.com/jr"]);
    assert.strictEqual(BrowserWindow.getAllWindows().length, 1);
  });
  await check("the ML extension's upload form still opens, and goes nowhere", async () => {
    const title = await js(top(), `(() => { const w = window.popup = window.open("", null, "width=200,height=200"); w.document.open(); w.document.write("<title>Upload</title><input type=file id=f>"); w.document.close(); return w.document.title + typeof w.document.getElementById("f").onclick + typeof w.nomoproDesktopPython + typeof w.electronAPI; })()`);
    assert.strictEqual(title, "Uploadobjectundefinedundefined");
    await js(top(), `void (popup.location.href = ${JSON.stringify(site.url)})`);
    await wait(700);
    const child = BrowserWindow.getAllWindows().find((w) => w !== win);
    assert.ok(!child.webContents.getURL().startsWith("http"), child.webContents.getURL());
    child.destroy();
  });
  // Not a guarantee, a fact to know: whether an embedded file:// page is isolated from the IDE page.
  console.log("  i embedded file page can reach into the IDE page: " + (await js(frames.jr, `(() => { try { return typeof window.top.nomoproDesktopPython; } catch (e) { return "no (" + e.name + ")"; } })()`)));
  other.close();
}

require("../../main.js");
run().catch((e) => { failed++; console.error(e); }).finally(() => {
  if (config) fs.writeFileSync(configFile, config);
  console.log(failed ? `${failed} failed` : "all passed");
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  app.exit(failed ? 1 : 0);
});
