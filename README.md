# Hopsan Web

Hopsan in the browser, in the spirit of the OpenModelica playground. The simulation engine is the
**unmodified HopsanCore and default component library (C++), cross-compiled to WebAssembly** with
Emscripten. There is no re-implemented physics. The web UI reuses Hopsan's own component icons, port
placement, help pages and `.hmf` model format, so models round-trip with desktop Hopsan.

**Live site:** https://timyhac.github.io/hopsan-web/

This is an unofficial project. It is not affiliated with or endorsed by the Hopsan Group or
Linköping University.

## Run locally

```sh
npm start            # serves web/ at http://localhost:8080
```

The compiled engine (`web/wasm/`) and synced assets (`web/library/`, `web/models/`) are already
built. Rebuild them only after changing `hopsan-src/` or `wasm/`.

## Features

- Opens, edits and saves `.hmf` files, and ships with the 22 Hopsan example models.
- Schematic editor:
  - Drag components from the library and drag between ports to connect them.
  - Move, rotate (R), flip (F), delete, duplicate, undo and redo.
  - Pan, zoom and box-select.
  - Double-click a subsystem to open it.
- Property panel for parameters, input variables and start values, with each component's Hopsan help page.
- Editable *HMF source* tab, like the playground's code view.
- Simulation runs in a Web Worker with progress and abort.
- Plotting:
  - Stacked subplots with drag-to-zoom (double-click resets) and a hover readout.
  - Pressure is shown in bar and flow in L/min.
  - CSV export and a "keep previous run" overlay.
  - Click a port after simulating to plot its variables.
- User libraries of subsystems (HopsanGUI's *Load Library*): *Libraries ▾* in the component library
  loads a library `.zip` or folder, and the browser keeps it for later visits. As in HopsanGUI, a
  library subsystem placed in a model is linked, not copied. The model stores its subtype,
  `external_path` and parameter values, and the engine reads the contents from the library.
  Opening one shows its contents read-only. *Make editable copy* (HopsanGUI's *Load As Internal
  System*) puts its contents into the model, to edit; the copy no longer follows the library.
- Models that read data files (CSV lookup tables, NumHop scripts): open them together with the
  `.hmf` (multi-select in *Open…*). For the bundled examples, these files are supplied automatically.
- The current model and plot setup are autosaved in the browser.
- Analysis menu (as in HopsanGUI):
  - Sensitivity analysis: runs many simulations in parallel workers and plots min/max/mean envelopes.
  - Optimization: Hopsan's Ops algorithms (Complex-RF, Nelder-Mead, particle swarm, differential
    evolution, genetic, parameter sweep) with HopsanGUI's objective function templates.
  - Energy losses per component.
  - Simulation time per component.

## Layout

| Path | What |
|---|---|
| `hopsan-src/` | Upstream Hopsan source (git clone of github.com/Hopsan/hopsan, unmodified) |
| `wasm/hopsan_wasm.cpp` | Thin C API over HopsanCore: load hmf, initialize, step, read logs (JSON plus raw doubles) |
| `wasm/extra_libraries.cpp` | Registers Hopsan's extension and example component libraries (compiled in unmodified) |
| `wasm/ops_binding.cpp` | Drives Hopsan's Ops optimization library; candidates are scored in JavaScript |
| `wasm/build.mjs` | Compiles HopsanCore, its dependencies, the default library and the binding with `em++` |
| `tools/sync-assets.mjs` | Copies Hopsan icons, appearance data, help and example models into `web/` |
| `web/js/engine.js` | JS wrapper for the wasm module (shared by the worker and the tests) |
| `web/js/model.js` | `.hmf` XML DOM editing; this is the single source of truth |
| `web/js/diagram.js`, `plot.js` | SVG schematic editor, canvas plots |
| `web/js/store.js` | Open model, undo/redo, autosave; emits `model` / `edited` / `results` events |
| `web/js/simclient.js`, `worker.js` | Simulation Web Worker and its main-thread client |
| `web/js/optimize.js`, `sensitivity.js`, `losses.js` | Analysis tools, translated from HopsanGUI |
| `web/js/panels/` | Library, properties, variables, messages, runs and analysis panels |
| `docs/UPSTREAM.md` | All non-UI custom code, why it exists, and which upstream code it follows |
| `web/js/app.js`, `dom.js` | Bootstrap and wiring; `h()` element helper |
| `test/` | `npm test`: see [Tests](#tests) |

## Rebuilding the engine

Prerequisites:
- **Emscripten SDK.** For example, clone it to `D:\emsdk` and run
  `python emsdk.py install latest && python emsdk.py activate latest`. emsdk needs Python 3.10 or newer.
- **Hopsan source** in `hopsan-src/`, with its core submodules:

```sh
git clone https://github.com/Hopsan/hopsan.git hopsan-src
git -C hopsan-src submodule update --init --depth 1 \
  HopsanCore/dependencies/sundials HopsanCore/dependencies/libnumhop HopsanCore/dependencies/indexingcsvparser
```

Then build:

```sh
node wasm/build.mjs        # incremental; set EMSDK / EMSDK_PYTHON if not auto-detected
node tools/sync-assets.mjs
npm test
```

The build defines `HOPSAN_INTERNALDEFAULTCOMPONENTS`, so the default library is linked statically
(wasm has no `dlopen`). Multithreading (`HOPSANCORE_USEMULTITHREADING`) and FMI (`USEFMI4C`) are left
off. A clean `-O2` build is slow, because the whole component library is one translation unit. After
that, editing only the binding relinks in about 20 s.

## Deploying the website

The site is the static `web/` folder. Every push to `main` runs the
[Deploy to GitHub Pages](.github/workflows/pages.yml) workflow:
1. Install dependencies and run `npm test`.
2. If the tests pass, publish `web/` to GitHub Pages.

You can also start it by hand from the repository's *Actions* tab.

The compiled wasm and synced Hopsan assets are committed, so the workflow needs neither Emscripten
nor the `hopsan-src` submodule. After changing `hopsan-src/` or `wasm/`, rebuild locally
(`npm run build`) and commit the updated `web/` files.

## Licensing

- `hopsan-src/` is a git submodule of upstream Hopsan. HopsanCore and the default component library
  are Apache-2.0; HopsanGUI is GPL-3.0.
- The site redistributes only Apache-2.0 and BSD/Boost-licensed material from Hopsan and its
  dependencies, plus Hopsan's example models. No HopsanGUI code or graphics are included.
- Notices and licence texts are in [`web/licenses/`](web/licenses/NOTICE.txt), linked from the
  page's *about* link.
- This project's own code has no licence file yet.

## How faithful is it?

The engine is unmodified HopsanCore 2.24.4, and the results have been checked against desktop Hopsan:
- **Against native HopsanCLI 2.24.4**, run in Linux on the same 18 example models: 4073 of 4139 logged
  variables are identical to its 7-digit output, and the remaining 66 differ by at most 0.0011%.
  All 66 are in the In-Line Axial Piston Machine model.
- **Against Hopsan's own validation suite** (`hopsan-src/Models/*Validations`, reference results
  recorded with HopsanCLI): all 36 models pass Hopsan's 1% criterion. This runs in `npm test` and CI.

For a list of everything custom outside the UI and why, see [docs/UPSTREAM.md](docs/UPSTREAM.md).

Four of Hopsan's examples name a component `Time`, a name HopsanCore reserves. Native HopsanCLI
refuses to load them. The web version renames such components on load (connections included) and
says so in *Messages*.

## Tests

`npm test` runs these suites:

| Suite | What it covers |
|---|---|
| `smoke` | The wasm core and all bundled examples |
| `model` | Editing `.hmf` files and diagram geometry |
| `ui` | The whole UI, simulated in jsdom against the real engine |
| `validation` | Hopsan's validation suite; needs the `hopsan-src` submodule |
| `analysis`, `tools` | Frequency response, data import, units; optimization, losses, sensitivity, timing against the engine |
| `browser` | Real Firefox: mouse and touch input, layout at window widths from phone to desktop, console errors. Skipped if Firefox isn't found; set `FIREFOX_PATH` to point at one. |

## Known limitations

- Compiled (C++) component libraries can't be loaded at run time: the default, extension and
  example libraries are compiled in. User libraries of subsystems do load (see above). No FMUs or
  multithreaded simulation.
- Subsystems stored as separate `.hmf` files (`external_path`) load only from a loaded library, matched
  by subtype as HopsanGUI does. Other external files can't be read: the browser has no folder to look in.
- About 1.5% of ports (ones Hopsan auto-places because the appearance file doesn't position them)
  are drawn at slightly different positions than in HopsanGUI. Connections still attach correctly.
- No HCOM scripting. Optimization uses the same Ops library through a dialog instead.
