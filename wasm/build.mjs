// Cross-compiles the unmodified HopsanCore + default component library to WebAssembly.
//
//   node wasm/build.mjs            incremental build -> web/wasm/hopsan.mjs + hopsan.wasm
//   node wasm/build.mjs --clean    rebuild everything
//
// Requires the Emscripten SDK. Set EMSDK (default D:/emsdk or ~/emsdk) and, on Windows,
// EMSDK_PYTHON if the default python is older than 3.10.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { cpus, homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const hs = join(root, 'hopsan-src');
const objDir = join(root, 'build', 'obj');
const outDir = join(root, 'web', 'wasm');
const release = !process.argv.includes('--debug');

if (process.argv.includes('--clean')) rmSync(join(root, 'build'), { recursive: true, force: true });

const emsdk = process.env.EMSDK || [ 'D:/emsdk', join(homedir(), 'emsdk') ].find(p => existsSync(p));
if (!emsdk) throw new Error('Emscripten SDK not found; set EMSDK');
const exe = process.platform === 'win32' ? '.exe' : '';
const emcc = join(emsdk, 'upstream', 'emscripten', 'emcc' + exe);
const empp = join(emsdk, 'upstream', 'emscripten', 'em++' + exe);
if (!process.env.EMSDK_PYTHON && process.platform === 'win32') {
  const py = [ '312', '313', '311', '310' ]
    .map(v => join(homedir(), 'AppData/Local/Programs/Python/Python' + v, 'python.exe')).find(p => existsSync(p));
  if (py) process.env.EMSDK_PYTHON = py;
}

const walk = (dir, ext) => readdirSync(dir, { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? walk(join(dir, e.name), ext) : ext.some(x => e.name.endsWith(x)) ? [ join(dir, e.name) ] : []);

const dep = join(hs, 'HopsanCore', 'dependencies');
const sundialsC = `kinsol/kinsol_spils kinsol/kinsol_ls kinsol/kinsol_io kinsol/kinsol_direct kinsol/kinsol_bbdpre
  kinsol/kinsol cvode/cvode cvode/cvode_io cvode/cvode_ls cvode/cvode_nls cvode/cvode_proj
  sunnonlinsol/newton/sunnonlinsol_newton sunnonlinsol/fixedpoint/sunnonlinsol_fixedpoint
  sunmatrix/dense/fsunmatrix_dense sunmatrix/dense/sunmatrix_dense nvector/serial/fnvector_serial
  nvector/serial/nvector_serial sundials/sundials_futils sundials/sundials_nvector_senswrapper
  sundials/sundials_nonlinearsolver sundials/sundials_version sundials/sundials_iterative sundials/sundials_band
  sundials/sundials_direct sundials/sundials_dense sundials/sundials_nvector sundials/sundials_linearsolver
  sundials/sundials_matrix sundials/sundials_math sunmatrix/band/sunmatrix_band sunlinsol/band/sunlinsol_band
  sunlinsol/dense/sunlinsol_dense`.split(/\s+/).map(f => join(dep, 'sundials', 'src', f + '.c'));

for (const d of [ 'sundials/src', 'libnumhop/src', 'indexingcsvparser/src' ]) {
  if (!existsSync(join(dep, d))) throw new Error(`Missing ${d}: run "git -C hopsan-src submodule update --init HopsanCore/dependencies/{sundials,libnumhop,indexingcsvparser}"`);
}

const sources = [
  ...walk(join(hs, 'HopsanCore', 'src'), [ '.cpp' ]),
  ...walk(join(dep, 'libnumhop', 'src'), [ '.cpp' ]),
  join(dep, 'indexingcsvparser', 'src', 'indexingcsvparser.cpp'),
  ...sundialsC,
  join(hs, 'componentLibraries', 'defaultLibrary', 'defaultComponentLibraryInternal.cpp'),
  join(root, 'wasm', 'hopsan_wasm.cpp'),
  // Hopsan's optimization library (unmodified) and its binding
  ...walk(join(hs, 'Ops', 'src'), [ '.cpp' ]),
  join(root, 'wasm', 'ops_binding.cpp'),
  // Hopsan's extension and example component libraries (unmodified), see extra_libraries.cpp
  join(hs, 'componentLibraries', 'extensionLibrary', 'extensionLibrary.cpp'),
  join(hs, 'componentLibraries', 'exampleComponentLib', 'exampleComponentLib.cpp'),
  join(root, 'wasm', 'extra_libraries.cpp'),
];
// Each component library exports the same entry points: give each its own name
const libraryFlags = src => {
  const lib = /componentLibraries[\\/](extensionLibrary|exampleComponentLib)[\\/]/.exec(src)?.[1]?.toLowerCase();
  return lib ? [ `-Dregister_contents=register_contents_${lib}`, `-Dget_hopsan_info=get_hopsan_info_${lib}` ] : [];
};

const includes = [
  'HopsanCore/include', 'HopsanCore/dependencies/libnumhop/include', 'HopsanCore/dependencies/indexingcsvparser/include',
  'HopsanCore/dependencies/rapidxml', 'HopsanCore/dependencies/sundials/include', 'HopsanCore/dependencies/sundials-extra/include',
  'HopsanCore/dependencies/sundials/src/sundials', 'componentLibraries/defaultLibrary', 'Ops/include',
].map(p => '-I' + join(hs, p));

const common = [ release ? '-O2' : '-O0', ...(release ? [] : [ '-g' ]), '-fwasm-exceptions',
  '-DHOPSAN_INTERNALDEFAULTCOMPONENTS', '-DHOPSAN_INTERNAL_EXTRACOMPONENTS', release ? '-DHOPSAN_BUILD_TYPE_RELEASE' : '-DHOPSAN_BUILD_TYPE_DEBUG',
  '-Wno-deprecated-declarations', '-Wno-unused-command-line-argument', ...includes ];

const run = (cmd, args) => new Promise((ok, fail) => {
  const p = spawn(cmd, args, { stdio: [ 'ignore', 'pipe', 'pipe' ] });
  let out = '';
  p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d);
  p.on('close', code => code === 0 ? ok(out) : fail(new Error(out || `${cmd} exited with ${code}`)));
});

mkdirSync(objDir, { recursive: true });
mkdirSync(outDir, { recursive: true });

const objects = sources.map(src => {
  const rel = relative(root, src).replace(/[\\/:&]/g, '_');
  return { src, obj: join(objDir, rel + '.o') };
});
const mtime = f => existsSync(f) ? statSync(f).mtimeMs : 0;
// Headers can change too: rebuild an object if it is older than any core/library header.
const newestHeader = Math.max(...[ join(hs, 'HopsanCore', 'include'), join(hs, 'componentLibraries', 'defaultLibrary'),
  join(hs, 'componentLibraries', 'extensionLibrary'), join(hs, 'componentLibraries', 'exampleComponentLib') ]
  .flatMap(d => walk(d, [ '.h', '.hpp', '.cci' ])).map(mtime));
const todo = objects.filter(o => mtime(o.obj) < Math.max(mtime(o.src), newestHeader));

console.log(`Compiling ${todo.length}/${objects.length} sources with ${emsdk} ...`);
let done = 0, failed = false;
const queue = [ ...todo ];
const worker = async () => {
  while (queue.length && !failed) {
    const { src, obj } = queue.shift();
    const isC = src.endsWith('.c');
    try {
      await run(isC ? emcc : empp, [ ...common, ...(isC ? [] : [ '-std=c++17' ]), ...libraryFlags(src), '-c', src, '-o', obj ]);
    } catch (e) {
      failed = true;
      console.error(`\nFAILED: ${relative(root, src)}\n${e.message}`);
    }
    done++;
    process.stdout.write(`\r  ${done}/${todo.length}`);
  }
};
const t0 = Date.now();
await Promise.all(Array.from({ length: Math.max(1, cpus().length) }, worker));
if (failed) process.exit(1);
console.log(`\nLinking ...`);

await run(empp, [ ...common, ...objects.map(o => o.obj),
  '-o', join(outDir, 'hopsan.mjs'),
  '-sMODULARIZE=1', '-sEXPORT_ES6=1', '-sEXPORT_NAME=createHopsan', '-sENVIRONMENT=web,worker,node',
  '-sALLOW_MEMORY_GROWTH=1', '-sINITIAL_MEMORY=64MB', '-sSTACK_SIZE=4MB',
  '-Wl,--wrap=clock_gettime',   // high-resolution timing for simulateAndMeasureTime (see hopsan_wasm.cpp)
  '-sEXPORTED_FUNCTIONS=_malloc,_free',
  '-sEXPORTED_RUNTIME_METHODS=ccall,cwrap,UTF8ToString,stringToNewUTF8,HEAPF64,FS', '-sFORCE_FILESYSTEM=1',
]);
const size = statSync(join(outDir, 'hopsan.wasm')).size;
console.log(`Built web/wasm/hopsan.wasm (${(size / 1048576).toFixed(1)} MB) in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
