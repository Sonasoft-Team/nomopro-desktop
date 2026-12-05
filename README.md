# nomopro-desktop

Electron wrapper for nomopro-gui desktop runtime.

This repo provides a minimal Electron main/preload bridge to run Python scripts natively and stream NDJSON command lines back to the renderer.

Quick start (development):

1. Install dependencies

```bash
npm install
```

2. Install the IDE (`src/gui` is not in git). Either the released build pinned in `gui.lock.json`:

```bash
npm run fetch:gui
```

or, to test an unreleased family build (e.g. Nomo Sim work), build it in `nomopro-mono` and install
that folder:

```bash
npm run fetch:gui -- --local ../nomopro-mono/openblock-gui/build
```

3. Start the app with the IDE you just installed:

```bash
npm run start:gui
```

Plain `npm start` loads the IDE from the GUI dev server on `http://127.0.0.1:8601` instead (start it
with `npm start` in `nomopro-mono/openblock-gui`), where the embedded Nomo C++ editor and the Nomo Sim
card (which swaps the window to the simulator) can't load. See `CLAUDE.md` for details.

API exposed to renderer (via preload):

- `window.platformInfo.isDesktop` — boolean
- `window.openblockDesktopPython.runPythonCode(code)` — invoke, returns `{ exitCode, stdout, stderr, commands }`
- `window.openblockDesktopPython.stopPythonCode()` — invoke, stops running process
- `electronAPI.on(channel, handler)` — subscribe to events; renderer can listen to `openblock-python-stdout` and `openblock-python-stderr` for live streaming.
- `electronAPI.nomoSim.open({ lang })` — swap the window to Nomo Sim (`lang` is `en` or `id`)
- `electronAPI.nomoSim.backToMenu()` — swap back to the landing page (reloads the GUI)
- `electronAPI.nomoSim.openFile()` — `.nomosim` open dialog; resolves `{ path, text }`, `null` (cancelled) or `{ error }`
- `electronAPI.nomoSim.saveFile({ path, suggestedName, text })` — save a `.nomosim`; resolves `{ path }`, `null` or `{ error }`

The `nomoSim` calls are accepted from the main frame only. That check is defence in depth, not an isolation boundary (a same-origin iframe could in principle reach `window.top`).

## Creating a Release

Releases are automated via GitHub Actions. To publish a new version:

1. Update the version in `package.json`.
2. Commit and push to `main`:
   ```bash
   git add package.json
   git commit -m "bump version to X.Y.Z"
   git push
   ```
3. Tag the commit and push the tag:
   ```bash
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

The workflow will:
1. **macOS**: build, test, create a GitHub Release draft, and upload `.dmg`.
2. **Windows**: wait for macOS to finish, then upload `.exe` to the same release.
3. Both artifacts appear under a single release — no manual intervention needed.

Notes:

- The current implementation is minimal and intended for development/testing only. Installer packaging and bundled Python are planned in the main project plan (`plan-desktop.md`).
