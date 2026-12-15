# What is custom, and why

This project aims to become part of the Hopsan organisation, so it keeps custom code to a minimum.
The simulation engine, component library, optimization algorithms, icons, help texts, unit tables
and example models all come unmodified from [Hopsan](https://github.com/Hopsan/hopsan) (the
`hopsan-src` submodule, pinned to a commit). This page lists all the other code, why it exists, and
which upstream code it follows. The UI (`web/js/diagram.js`, `plot.js`, `panels/`, `app.js`,
`store.js`, `css/`) is new by nature and isn't covered here.

**No upstream file is patched.** Every difference from desktop Hopsan is in the files below.

## 1. Build and native binding (C++)

HopsanCore has no C API that JavaScript can call, and HopsanGUI's `CoreAccess` layer depends on Qt.
A thin binding is therefore unavoidable.

| File | Lines | What it does | Upstream code it uses |
|---|---|---|---|
| `wasm/build.mjs` | 134 | Compiles HopsanCore, its bundled dependencies (sundials, libnumhop, indexingcsvparser), the default component library (`HOPSAN_INTERNALDEFAULTCOMPONENTS`), the extension and example libraries, Ops and the binding files with Emscripten | Source lists follow HopsanCore's CMake files |
| `wasm/hopsan_wasm.cpp` | 360 | `extern "C"` functions: load an `.hmf`, set parameters, initialize, simulate to time *t*, finalize, return logged data (JSON metadata plus raw doubles), messages, the library's component interfaces, live node access (for animation), per-component timing, HPF loading | `hopsan::HopsanEssentials`, `ComponentSystem`, `loadHopsanParameterFile`, `simulateAndMeasureTime`; the same calls HopsanCLI makes |
| `wasm/extra_libraries.cpp` | 24 | Registers the extension and example component libraries. Their own `.cpp` files are compiled in unmodified, and their `register_contents()` entry points (renamed per library with `-D` flags) are called from HopsanCore's existing `register_extra_components()` hook. | `HOPSAN_INTERNAL_EXTRACOMPONENTS`, the hook HopsanGenerator uses for executable and FMU export |
| `wasm/ops_binding.cpp` | 179 | Drives Hopsan's Ops optimization library. The C++ `Ops::Evaluator` calls back into JavaScript to score each candidate. Settings use HCOM's `opt set` names. | `Ops::Worker*` classes; option names and setters as in HopsanGUI's `OptimizationHandler::setOptionValue` |

Two workarounds in the binding are worth knowing about upstream:

- **Timer resolution.** HopsanCore times components with `clock_gettime(CLOCK_REALTIME)`, which
  has 1 ms resolution in browsers. The link flag `--wrap=clock_gettime` routes it to the monotonic
  clock instead (`hopsan_wasm.cpp`, 3 lines). Upstream fix: use `CLOCK_MONOTONIC` /
  `std::chrono::steady_clock`.
- **Libraries list their components in two places.** `extensionLibrary.xml`, which HopsanGenerator
  reads for exports, lists 9 components. The library's own registration code (`Components.cci`)
  registers 13. The web build uses the registration code, so it matches what desktop Hopsan loads.
  `ElectricInductanceC` exists in both the extension and the default library; as on the desktop,
  the default one wins.
- **Ops leaves algorithm factors uninitialised.** For example, `WorkerComplexRF` (`mAlpha`,
  `mGamma`) and `WorkerSimplex` (`mRandomFactor`) never initialise these. HopsanGUI's generated
  scripts always set them, so desktop Hopsan never notices. The web version applies the script
  wizard's defaults on every run (`ALGORITHMS` in `web/js/optimize.js`). Without them, Complex-RF
  converged on the worst corner of the parameter box in some runs. Upstream fix: initialise the
  members in the constructors.

A CMake toolchain or preset for Emscripten could replace `build.mjs` if maintainers prefer CMake.
The source lists would then come from the existing CMake files.

## 2. Browser plumbing (JavaScript)

| File | Lines | Why |
|---|---|---|
| `web/js/engine.js` | 128 | Typed wrapper over the C functions; shared by the Web Worker and the Node tests |
| `web/js/worker.js` | 86 | Runs the engine off the UI thread. WebAssembly can't be interrupted, so abort terminates the worker. |
| `web/js/simclient.js` | 109 | Message passing to the worker. Includes a pool of workers for parallel runs (sensitivity analysis), the browser's stand-in for HopsanGUI's threads. |
| `tools/sync-assets.mjs` | 189 | Copies icons, appearance data, help pages, unit tables and example models from `hopsan-src` into `web/` at build time, and converts the appearance XML to JSON. Only the few built-in icons (system ports, text boxes) are original drawings. |
| `server.js` | 34 | Static file server for local use and the tests |

## 3. HopsanGUI logic re-implemented in JavaScript

These features live in HopsanGUI, which is Qt C++ and can't be compiled to WebAssembly without
porting Qt. Each module is a small, direct translation that cites its HopsanGUI source in a header
comment, and keeps the same formulas, defaults and file formats.

| File | Lines | Follows (HopsanGUI) |
|---|---|---|
| `web/js/model.js` | 288 | `.hmf` reading and writing (`loadsave`, `GUIContainerObject`). Unknown elements are kept untouched, so files round-trip through desktop Hopsan. |
| `web/js/editing.js` | 278 | Grouping into subsystems, system ports, copy/paste, align (`GUIContainerObject`) |
| `web/js/params.js` | 138 | HPF and SSV export/import (`exportModelParametersToHpf/Ssv`). The core's own HPF reader is exposed too, and tests check that both agree. |
| `web/js/units.js` | 54 | Unit conversion from `hopsan-default-configuration.xml` |
| `web/js/animation.js` | 344 | `AnimatedComponent`, `AnimatedConnector`, the animation XML |
| `web/js/plot.js` (`frequencyResponse`) | ~30 | `createBodeVariables` (Bode and Nyquist) |
| `web/js/losses.js` | 46 | `ModelObject::showLosses`: ∫ intensity·flow dt per power port, with the sign inverted for Q-type components |
| `web/js/sensitivity.js` | 53 | `SensitivityAnalysisDialog`: uniform or normal sampling, min/max envelope |
| `web/js/optimize.js` | 87 | HCOM objective templates (`Scripts/HCOM/objFuncTemplates`), the script wizard's total-objective formula and its default settings |
| `web/js/importdata.js` | 47 | Importing Hopsan's CSV result format |
| `web/js/markdown.js` | 61 | Rendering component help pages, including Hopsan's `EQUATION`/`EQREF` markup |

**How to shrink this further.** Most of these are model-level computations with no Qt in them:
losses, objective functions, Bode, HPF/SSV, unit conversion and subsystem grouping. If upstream
moved them into a Qt-free library, or into HopsanCore utilities, the web version would call the
compiled C++ and delete the JavaScript copies. Desktop Hopsan would then share the exact same code.
Losses, objective functions and Bode would be the easiest first steps.

## 4. Not reproduced

- HCOM scripting. It is tied to HopsanGUI; optimization uses the same Ops library and objective
  templates, set up through a dialog instead of a script.
- Loading compiled component libraries at run time (C++ user libraries, FMUs, code generation), which
  needs a native compiler. Libraries shipped with Hopsan are compiled in at build time instead.
  Libraries of subsystems (`.hmf` plus appearance files) do load, linked as in HopsanGUI
  (`SystemObject::addModelObject`, `loadFunctions.cpp`): HopsanCore resolves `external_path` itself
  once the library's files are written into its file system (`web/js/userlib.js`).
- The Grafcet parts of the extension library, which are subsystems stored as separate `.hmf` files
  (external subsystems aren't supported yet).
- Multithreaded simulation of a single model. Browsers support wasm threads only on specially
  configured servers, and GitHub Pages isn't one.

## How the copies are checked

`npm test` compares results with Hopsan's own validation suite (`hopsan-src/Models/*Validations`)
and checks every bundled example. Desktop Hopsan was also used to check that web-saved and web-grouped
models load and give identical results in HopsanGUI, that HPF files are read by HopsanCore, and
that the results match native HopsanCLI. See *How faithful is it?* in the README.
