// End-to-end checks in a real Firefox (installed browser, driven by puppeteer-core over WebDriver BiDi).
// Covers what jsdom cannot: real mouse/touch event behaviour, layout at different window widths.
// Skipped when no Firefox is found (set FIREFOX_PATH to point at one).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { spawn, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const firefox = [ process.env.FIREFOX_PATH, 'C:/Program Files/Mozilla Firefox/firefox.exe', '/usr/bin/firefox', '/Applications/Firefox.app/Contents/MacOS/firefox',
  (() => { try { return execSync('command -v firefox', { stdio: [ 'ignore', 'pipe', 'ignore' ] }).toString().trim(); } catch { return null; } })(),
].find(p => p && existsSync(p));
const skip = !firefox && 'Firefox not found (set FIREFOX_PATH)';

let server, browser, page, base;
const consoleErrors = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));

before(async () => {
  if (skip) return;
  // Port 0: the OS picks a free port (fixed ranges can hit ports Windows reserves for Hyper-V/WSL)
  server = spawn(process.execPath, [ fileURLToPath(new URL('../server.js', import.meta.url)), '0' ], { stdio: [ 'ignore', 'pipe', 'inherit' ] });
  base = await new Promise((resolve, reject) => {
    server.stdout.on('data', d => { const m = /running at (http:\/\/\S+)/.exec(d); if (m) resolve(m[1] + '/'); });
    server.on('exit', code => reject(new Error(`server exited (${code})`)));
  });
  const puppeteer = (await import('puppeteer-core')).default;
  browser = await puppeteer.launch({ browser: 'firefox', executablePath: firefox, headless: true });
  page = await browser.newPage();
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', e => consoleErrors.push(e.message));
  page.on('dialog', d => d.accept());
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForFunction(() => /components/.test(document.getElementById('status').textContent)
    && document.querySelectorAll('#diagram .comp').length, { timeout: 60000 });
});
after(async () => {
  await browser?.close();
  server?.kill();
});

// ---- helpers (evaluated in the page) ----
const center = name => page.evaluate(n => {
  const g = [ ...document.querySelectorAll('#diagram .comp') ].find(g => g.__comp.getAttribute('name') === n);
  const r = g.querySelector('[data-comp]').getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}, name);
const text = sel => page.$eval(sel, e => e.textContent.trim());
const hasComp = name => page.evaluate(n => [ ...document.querySelectorAll('#diagram .comp') ].some(g => g.__comp.getAttribute('name') === n), name);
async function openExample(file, waitFor) {
  await page.select('#sel-example', file);
  await page.waitForFunction(n => [ ...document.querySelectorAll('#diagram .comp') ].some(g => g.__comp.getAttribute('name') === n), { timeout: 30000 }, waitFor);
  await sleep(300);
}
async function simulate() {
  await page.evaluate(() => { document.getElementById('status').textContent = '...'; });
  await page.click('#btn-sim');
  await page.waitForFunction(() => /^Simulat(ed|ion)/.test(document.getElementById('status').textContent), { timeout: 60000 });
  return text('#status');
}

test('loads and simulates the default example', { skip }, async () => {
  assert.match(await simulate(), /^Simulated 3 s .* 168 variables/);
});

test('Simulate button stays on screen at common window widths', { skip }, async () => {
  for (const [ width, height ] of [ [ 1440, 900 ], [ 1280, 800 ], [ 1024, 700 ], [ 768, 1024 ], [ 390, 844 ] ]) {
    await page.setViewport({ width, height });
    await sleep(250);
    const box = await page.$eval('#btn-sim', b => { const r = b.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; });
    assert.ok(box.left >= 0 && box.right <= width && box.top >= 0 && box.bottom <= height, `Simulate button off screen at ${width}x${height}: ${JSON.stringify(box)}`);
    const diagram = await page.$eval('#diagram', d => d.getBoundingClientRect().width);
    assert.ok(diagram > width * 0.4, `diagram only ${diagram}px wide at ${width}px`);
  }
  await page.setViewport({ width: 1440, height: 900 });
  await sleep(250);
});

test('double-clicking a subsystem opens it', { skip }, async () => {
  await openExample('models/Sub System Example.hmf', 'Servo1');
  const c = await center('Servo1');
  await page.mouse.click(c.x, c.y, { count: 2 });
  await sleep(300);
  assert.equal(await text('#breadcrumb'), 'Sub_System_Example › Servo1');
  await page.click('#breadcrumb a');
  await sleep(200);
  assert.ok(await hasComp('Servo1'));
});

test('a plain click inside a multi-selection selects just that component', { skip }, async () => {
  await openExample('models/Position Servo.hmf', 'Mass');
  const m = await center('Mass'), c = await center('Cylinder_C');
  await page.mouse.click(m.x, m.y);
  await page.keyboard.down('Control');
  await page.mouse.click(c.x, c.y);
  await page.keyboard.up('Control');
  assert.equal(await text('#props-title'), '2 components selected');
  await page.mouse.click(m.x, m.y);
  await sleep(150);
  assert.equal(await text('#props-title'), 'Mass');
});

test('component help hides Hopsan markup comments', { skip }, async () => {
  const m = await center('Mass');
  await page.mouse.click(m.x, m.y);
  await page.waitForFunction(() => document.querySelector('.help') && !/Loading help/.test(document.querySelector('.help').textContent), { timeout: 10000 });
  const help = await text('.help');
  assert.ok(help.length > 50, 'help is empty');
  assert.ok(!/<!--|EQUATION|EQREF/.test(help), 'raw help markup visible');
  // The Mass help page has 6 equations, typeset with KaTeX (as in HopsanGUI)
  assert.equal(await page.$$eval('.help .equation', e => e.length), 6);
  await page.waitForFunction(() => [ ...document.querySelectorAll('.help .equation') ].every(e => e.querySelector('.katex')), { timeout: 15000 });
});

test('models using names HopsanCore reserves ("Time") are repaired on load', { skip }, async () => {
  await openExample('models/1D_Lookup_Table.hmf', 'Time_1');
  assert.ok(await page.$$eval('.msg.warning', m => m.some(x => /Renamed "Time" to "Time_1"/.test(x.textContent))));
  const before = await page.$$eval('.msg', m => m.length);
  assert.match(await simulate(), /^Simulated/);
  const errors = await page.$$eval('.msg', (m, n) => m.slice(n).filter(x => /error|fatal/.test(x.className)).map(x => x.textContent), before);
  assert.deepEqual(errors, []);
});

test('narrow screens: drawers open and close; tapping a library item adds it', { skip }, async () => {
  await page.setViewport({ width: 390, height: 844 });
  await sleep(300);
  await page.click('#btn-new');
  await sleep(300);
  const libraryShown = () => page.$eval('.library', el => { const r = el.getBoundingClientRect(); return r.right > 10; });
  assert.equal(await libraryShown(), false, 'library drawer should start hidden');
  await page.click('#btn-show-library');
  await sleep(350);
  assert.equal(await libraryShown(), true, 'library drawer did not open');
  await page.type('#lib-search', 'laminar');
  await sleep(200);
  const item = await page.evaluateHandle(() => [ ...document.querySelectorAll('.lib-item') ].find(i => i.title.startsWith('HydraulicLaminarOrifice\n')));
  await item.asElement().click();
  await sleep(400);
  assert.equal(await page.$$eval('#diagram .comp', g => g.length), 1, 'tap did not add the component');
  assert.equal(await libraryShown(), false, 'library drawer should close after adding');
  await page.click('#btn-show-props');
  await sleep(350);
  assert.ok(await page.$eval('.props', el => el.getBoundingClientRect().left < 390), 'properties drawer did not open');
  await page.mouse.click(20, 420);   // tap the uncovered strip of backdrop beside the drawer
  await sleep(350);
  assert.ok(await page.$eval('.props', el => el.getBoundingClientRect().left >= 389), 'backdrop did not close the drawer');
  await page.setViewport({ width: 1440, height: 900 });
});

test('animation replays the results: parts move, hydraulic wires are coloured, editing is locked', { skip }, async () => {
  await openExample('models/Position Servo.hmf', 'Mass');
  await simulate();
  await page.click('#btn-animate');
  await page.waitForFunction(() => !document.getElementById('anim-bar').hidden && document.querySelector('#diagram g.anim'));
  await page.click('#anim-play');   // pause, then scrub
  const scrub = async f => {
    await page.$eval('#anim-slider', (s, f) => { s.value = Math.round(f * s.max); s.dispatchEvent(new Event('input')); }, f);
    return page.evaluate(() => ({
      transforms: [ ...document.querySelectorAll('#diagram g.anim g') ].map(g => g.getAttribute('transform')).join('|'),
      wireColours: [ ...document.querySelectorAll('#diagram path.wire') ].map(p => p.style.stroke).filter(Boolean),
    }));
  };
  const early = await scrub(0), late = await scrub(0.9);
  assert.notEqual(early.transforms, late.transforms, 'moving parts did not move');
  assert.ok(late.wireColours.length >= 4, 'hydraulic wires not coloured');
  assert.ok(late.wireColours.some(c => c !== early.wireColours[late.wireColours.indexOf(c)]), 'wire colours did not change with pressure');
  // Editing is locked: clicking a component does not select it
  const m = await center('Mass');
  await page.mouse.click(m.x, m.y);
  assert.equal(await text('#props-title'), 'Model');
  await page.click('#anim-exit');
  assert.equal(await page.$$eval('#diagram g.anim', g => g.length), 0);
  assert.ok(await page.$eval('#anim-bar', b => b.hidden));
});

test('real-time animation: dragging a slider and holding a switch drive the live model', { skip }, async () => {
  // Build slider -> lamp and (momentary) switch -> lamp with the app's own modules
  await page.evaluate(async () => {
    const { HopsanModel } = await import('./js/model.js');
    const { store } = await import('./js/store.js');
    const m = HopsanModel.empty();
    const add = (type, name, x, y, subtype) => m.addComponent(store.ifaces[type], name, x, y, subtype);
    add('SignalAnimationSlider', 'Slider', 2400, 2500);
    add('SignalAnimationLamp', 'LampA', 2500, 2500);
    add('SignalAnimationSwitch', 'Switch', 2400, 2620, 'SignalAnimationMomentarySwitch');   // a subtype variant
    add('SignalAnimationLamp', 'LampB', 2500, 2620);
    m.addConnection({ comp: 'Slider', port: 'out' }, { comp: 'LampA', port: 'in' });
    m.addConnection({ comp: 'Switch', port: 'out' }, { comp: 'LampB', port: 'in' });
    store.open(m);
  });
  await sleep(300);
  await page.click('#btn-animate');   // no results yet: starts in real-time mode
  await page.waitForFunction(() => document.getElementById('anim-realtime').classList.contains('active')
    && parseFloat(document.getElementById('anim-time').textContent) > 0.2, { timeout: 15000 });
  const lampLit = name => page.evaluate(n => {
    const g = [ ...document.querySelectorAll('#diagram .comp') ].find(g => g.__comp.getAttribute('name') === n);
    return g.querySelector('g.anim g').getAttribute('visibility') === 'visible';
  }, name);
  assert.equal(await lampLit('LampA'), false);
  assert.equal(await lampLit('LampB'), false);

  // Drag the slider knob down most of its travel: output > 0.5 lights lamp A
  const knob = await page.evaluate(() => {
    const g = [ ...document.querySelectorAll('#diagram .comp') ].find(g => g.__comp.getAttribute('name') === 'Slider');
    const r = g.querySelector('g.adjustable image').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, scale: g.querySelector('g.anim').getScreenCTM().a };
  });
  await page.mouse.move(knob.x, knob.y);
  await page.mouse.down();
  await page.mouse.move(knob.x, knob.y + 80 * knob.scale, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(() => {
    const g = [ ...document.querySelectorAll('#diagram .comp') ].find(g => g.__comp.getAttribute('name') === 'LampA');
    return g.querySelector('g.anim g').getAttribute('visibility') === 'visible';
  }, { timeout: 10000 });

  // Momentary switch: lamp B is lit only while the switch is held
  const sw = await page.evaluate(() => {
    const g = [ ...document.querySelectorAll('#diagram .comp') ].find(g => g.__comp.getAttribute('name') === 'Switch');
    const r = g.querySelector('g.anim image').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.mouse.move(sw.x, sw.y);
  await page.mouse.down();
  await sleep(400);
  assert.equal(await lampLit('LampB'), true, 'lamp B should light while the switch is held');
  await page.mouse.up();
  await sleep(400);
  assert.equal(await lampLit('LampB'), false, 'lamp B should go out on release');
  await page.click('#anim-exit');
});

test('plots: units, comparing runs, importing data, Bode diagram, PNG export', { skip }, async () => {
  await page.setViewport({ width: 1440, height: 900 });
  await openExample('models/Position Servo.hmf', 'Mass');
  await page.click('#btn-clear-plot');
  await page.$eval('#chk-hold', c => { if (!c.checked) c.click(); });   // compare with previous run
  await simulate();
  await page.$eval('#var-search', i => { i.value = 'Servo_Valve'; i.dispatchEvent(new Event('input')); });
  await page.evaluate(() => {
    document.querySelectorAll('#var-tree details').forEach(d => { d.open = true; });
    [ ...document.querySelectorAll('#var-tree .var-item') ].find(i => i.textContent.startsWith('PA.Pressure')).click();
  });
  // Unit choice from Hopsan's unit table (applies to every pressure curve)
  const pressureUnit = () => page.evaluate(() => [ ...document.querySelectorAll('.legend .entry') ]
    .find(e => e.textContent.includes('PA.Pressure'))?.querySelector('.unit-select')?.value);
  const setPressureUnit = u => page.evaluate(u => {
    const s = [ ...document.querySelectorAll('.legend .entry') ].find(e => e.textContent.includes('PA.Pressure')).querySelector('.unit-select');
    s.value = u;
    s.dispatchEvent(new Event('change'));
  }, u);
  assert.equal(await pressureUnit(), 'bar');
  await setPressureUnit('MPa');
  assert.equal(await pressureUnit(), 'MPa');
  await setPressureUnit('bar');

  // A second run with another gain: the previous run is overlaid; both are listed in Runs
  await page.evaluate(() => {
    const g = [ ...document.querySelectorAll('#diagram .comp') ].find(g => /Gain/.test(g.__comp.getAttribute('typename')));
    g.querySelector('[data-comp]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    document.getElementById('diagram').dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
  });
  await page.evaluate(() => {
    const input = [ ...document.querySelectorAll('.prow') ].find(r => r.querySelector('label').textContent === 'k')?.querySelector('input');
    input.value = '0.002'; input.dispatchEvent(new Event('change'));
  });
  await simulate();
  await page.click('[data-btab="runs"]');
  const runs = await page.$$eval('#runs .run', r => r.map(x => x.textContent));
  assert.equal(runs.length, 2, runs.join(' | '));
  assert.ok(await page.$eval('#runs .run:not(.current) input', c => c.checked), 'previous run should be overlaid');

  // Import a CSV (column format, bar) and plot it
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File([ 'time [s],Measured pressure [bar]\n0,1\n1,50\n2,100\n3,100\n' ], 'rig.csv', { type: 'text/csv' }));
    const input = document.querySelector('#runs input[type=file]');
    input.files = dt.files;
    input.dispatchEvent(new Event('change'));
  });
  await page.waitForFunction(() => [ ...document.querySelectorAll('#runs .run') ].some(r => r.textContent.includes('rig')));
  await page.click('[data-btab="plot"]');
  await page.$eval('#var-search', i => { i.value = 'Measured'; i.dispatchEvent(new Event('input')); });
  await page.click('#var-tree .var-item');
  assert.ok(await page.$$eval('.legend .entry', e => e.some(x => x.textContent.includes('rig: Measured pressure'))));
  await page.$eval('#var-search', i => { i.value = ''; i.dispatchEvent(new Event('input')); });

  // Bode diagram of the cylinder position vs the valve input: two panels (gain, phase)
  const before = await page.$$eval('#plots canvas', c => c.length);
  await page.click('#btn-freq');
  await page.click('#freq-popup button.primary');
  assert.equal(await page.$$eval('#plots canvas', c => c.length), before + 2);
  assert.ok(await page.$$eval('.legend .entry', e => e.some(x => x.textContent.startsWith('Bode diagram'))));
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/plots.png' });

  // PNG export produces an image of the plots
  const size = await page.evaluate(async () => {
    const urls = [];
    const orig = URL.createObjectURL;
    URL.createObjectURL = b => { urls.push(b); return orig(b); };
    document.getElementById('btn-png').click();
    for (let i = 0; i < 50 && !urls.length; i++) await new Promise(r => setTimeout(r, 50));
    URL.createObjectURL = orig;
    return urls[0] ? { type: urls[0].type, size: urls[0].size } : null;
  });
  assert.equal(size?.type, 'image/png');
  assert.ok(size.size > 5000, `PNG only ${size?.size} bytes`);
});

test('editing: group into subsystem, system ports, copy/paste, text box, view options, find, undo history', { skip }, async () => {
  await page.setViewport({ width: 1440, height: 900 });
  await openExample('models/Position Servo.hmf', 'Mass');
  const count = () => page.$$eval('#diagram .comp:not(.textbox)', g => g.length);
  const clickComp = async name => { const c = await center(name); await page.mouse.click(c.x, c.y); };
  const menuItem = async (menu, label) => {
    await page.click(menu);
    await page.evaluate(l => [ ...document.querySelectorAll('.menu .item') ].find(i => i.textContent.includes(l)).click(), label);
  };
  const n0 = await count();

  // Ctrl+G groups the selected Mass into a subsystem (Q-type boundary)
  await clickComp('Mass');
  await page.keyboard.down('Control'); await page.keyboard.press('g'); await page.keyboard.up('Control');
  await sleep(200);
  assert.ok(await hasComp('Subsystem') && !(await hasComp('Mass')));
  assert.equal(await count(), n0);
  assert.match(await simulate(), /^Simulated/);
  // Open it, add a system port from the Edit menu, go back up: the subsystem icon has the new port
  const portsOf = () => page.evaluate(() => [ ...document.querySelectorAll('#diagram .comp') ].find(g => g.__comp.getAttribute('name') === 'Subsystem').querySelectorAll('.port').length);
  const portsBefore = await portsOf();
  const s = await center('Subsystem');
  await page.mouse.click(s.x, s.y, { count: 2 });
  await sleep(200);
  assert.match(await text('#breadcrumb'), /Subsystem/);
  await menuItem('#btn-edit-menu', 'Add system port');
  await page.click('#breadcrumb a');
  await sleep(200);
  assert.equal(await portsOf(), portsBefore + 1);
  // As in Hopsan, an unconnected port is an error; undo removes it again
  assert.match(await simulate(), /failed/);
  assert.ok(await page.$$eval('.msg.error', m => m.some(x => /is not connected/.test(x.textContent))));
  await page.click('#btn-undo');
  await sleep(200);
  // Undo returns to where the edit was made (inside the subsystem): go back up
  if (await page.$('#breadcrumb a')) { await page.click('#breadcrumb a'); await sleep(200); }
  assert.equal(await portsOf(), portsBefore);
  assert.match(await simulate(), /^Simulated/);

  // Copy + paste (keyboard)
  await clickComp('Cylinder_C');
  await page.keyboard.down('Control'); await page.keyboard.press('c'); await page.keyboard.press('v'); await page.keyboard.up('Control');
  await sleep(200);
  assert.ok(await hasComp('Cylinder_C_1'));

  // Text box: add from the Edit menu and edit its text in the properties panel
  await menuItem('#btn-edit-menu', 'Add text box');
  await sleep(200);
  assert.equal(await text('#props-title'), 'Text box');
  await page.$eval('#props textarea', t => { t.value = 'Valve block'; t.dispatchEvent(new Event('change')); });
  await sleep(150);
  assert.ok(await page.$$eval('#diagram .textbox-text', t => t.some(x => x.textContent === 'Valve block')));

  // View: hide signal components, then restore
  const signals = () => page.evaluate(() => [ ...document.querySelectorAll('#diagram .comp') ].some(g => /Signal/.test(g.__comp.getAttribute('typename'))));
  assert.ok(await signals());
  await menuItem('#btn-view-menu', 'Signal components');
  assert.equal(await signals(), false);
  await menuItem('#btn-view-menu', 'Signal components');
  assert.ok(await signals());

  // Find (Ctrl+F): type, Enter selects and centres the component
  await page.click('#diagram');
  await page.keyboard.down('Control'); await page.keyboard.press('f'); await page.keyboard.up('Control');
  await page.type('#find-popup input', 'relief');
  await page.keyboard.press('Enter');
  assert.match(await text('#props-title'), /Relief/i);

  // Undo history: jump back over the text box edit, text box and paste in one go
  await menuItem('#btn-edit-menu', 'Undo history');
  const steps = await page.$$eval('#find-popup .item', i => i.map(x => x.textContent));
  assert.ok(steps.length >= 4, steps.join(' | '));
  const pasteStep = steps.findIndex(s => s.startsWith('Paste'));
  assert.ok(pasteStep >= 0, steps.join(' | '));
  await page.evaluate(i => document.querySelectorAll('#find-popup .item')[i].click(), pasteStep);
  await sleep(200);
  assert.equal(await hasComp('Cylinder_C_1'), false, `paste undone (history: ${steps.join(' | ')})`);
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/editing.png' });
});

test('export: parameters (HPF, SSV) and diagram (PNG, SVG); opening an HPF applies it', { skip }, async () => {
  await openExample('models/Position Servo.hmf', 'Mass');
  // Capture what the Export menu hands to the browser as a download
  const exported = label => page.evaluate(async label => {
    const blobs = [];
    const orig = URL.createObjectURL;
    URL.createObjectURL = b => { blobs.push(b); return orig(b); };
    document.getElementById('btn-export-menu').click();
    [ ...document.querySelectorAll('.menu .item') ].find(i => i.textContent.includes(label)).click();
    for (let i = 0; i < 100 && !blobs.length; i++) await new Promise(r => setTimeout(r, 50));
    URL.createObjectURL = orig;
    const b = blobs[0];
    if (!b) return null;
    const text = b.type.startsWith('image/png') ? null : await b.text();
    const bytes = b.type === 'image/png' ? btoa(String.fromCharCode(...new Uint8Array(await b.arrayBuffer()))) : null;
    return { type: b.type, size: b.size, text, bytes };
  }, label);
  const hpf = await exported('Parameters as HPF');
  assert.match(hpf.text, /<hopsanparameterfile[\s\S]*name="Mass"/);
  const ssv = await exported('Parameters as SSV');
  assert.match(ssv.text, /<ssv:Parameter name="Mass\.m">/);
  const svg = await exported('Diagram as SVG');
  assert.match(svg.text, /^<svg[\s\S]*data:image\/svg\+xml;base64/);   // icons inlined: the file stands alone
  const png = await exported('Diagram as PNG');
  assert.equal(png.type, 'image/png');
  assert.ok(png.size > 20000, `PNG only ${png.size} bytes`);
  if (process.env.SHOTS) (await import('node:fs')).writeFileSync(process.env.SHOTS + '/diagram-export.png', Buffer.from(png.bytes, 'base64'));

  // Opening an HPF (with the mass changed) applies it to the open model
  const edited = hpf.text.replace(/(<component [^>]*name="Mass">[\s\S]*?<parameter name="m" value=")[^"]*"/, '$1321"');
  await page.evaluate(text => {
    const dt = new DataTransfer();
    dt.items.add(new File([ text ], 'heavier.hpf'));
    const input = document.getElementById('file-open');
    input.files = dt.files;
    input.dispatchEvent(new Event('change'));
  }, edited);
  await page.waitForFunction(() => [ ...document.querySelectorAll('.msg') ].some(m => /heavier\.hpf: updated 1 parameter/.test(m.textContent)), { timeout: 10000 });
  const m = await center('Mass');
  await page.mouse.click(m.x, m.y);
  assert.equal(await page.evaluate(() => [ ...document.querySelectorAll('.prow') ].find(r => r.querySelector('label').textContent === 'm').querySelector('input').value), '321');
});

test('analysis menu: losses, simulation times, sensitivity analysis, optimization', { skip }, async () => {
  await page.setViewport({ width: 1440, height: 900 });
  await openExample('models/Position Servo.hmf', 'Mass');
  assert.match(await simulate(), /^Simulated/);
  const menuItem = async label => {
    await page.click('#btn-analysis-menu');
    await page.evaluate(l => [ ...document.querySelectorAll('.menu .item') ].find(i => !i.closest('[hidden]') && i.textContent.includes(l)).click(), label);
  };
  const dialog = () => page.$eval('#analysis-dialog', e => (e.hidden ? '' : e.textContent));

  await menuItem('Energy losses');
  assert.match(await dialog(), /Pressure_Relief_Valve/);
  assert.match(await dialog(), /Total losses/);

  await menuItem('Measure simulation times');
  await page.waitForFunction(() => /time steps/.test(document.getElementById('analysis-dialog').textContent), { timeout: 30000 });
  assert.match(await dialog(), /Average per component type/);

  // Sensitivity: 6 runs of the gain in parallel workers -> min/max/mean curves are plotted
  await menuItem('Sensitivity analysis');
  await page.evaluate(() => {
    const d = document.getElementById('analysis-dialog');
    d.querySelector('.frow input').value = '6';
    const sel = d.querySelector('.arows select');
    sel.value = [ ...sel.options ].find(o => o.textContent === 'GainP.k#Value').value;
    sel.dispatchEvent(new Event('change'));
    [ ...d.querySelectorAll('button') ].find(b => b.textContent === 'Run').click();
  });
  await page.waitForFunction(() => /Done: 6 simulations/.test(document.getElementById('analysis-dialog').textContent), { timeout: 60000 });
  assert.ok(await page.$$eval('.legend .entry', es => es.some(e => /\(max\)/.test(e.textContent))));

  // Optimization: a few iterations, then apply the best gain to the model
  await menuItem('Optimization');
  await page.evaluate(() => {
    const d = document.getElementById('analysis-dialog');
    d.querySelector('.frow input').value = '15';   // max evaluations
    const sel = d.querySelector('.arows select');
    sel.value = [ ...sel.options ].find(o => o.textContent === 'GainP.k#Value').value;
    sel.dispatchEvent(new Event('change'));
    [ ...d.querySelectorAll('button') ].find(b => b.textContent === 'Start optimization').click();
  });
  await page.waitForFunction(() => /Finished: \d+ evaluations/.test(document.getElementById('analysis-dialog').textContent), { timeout: 60000 });
  await page.evaluate(() => [ ...document.querySelectorAll('#analysis-dialog button') ].find(b => b.textContent === 'Apply to model').click());
  assert.ok(await page.$$eval('.msg', m => m.some(x => /Applied 1 optimized parameter/.test(x.textContent))));
  await page.click('#analysis-dialog .close');
});

test('no browser console errors', { skip }, () => {
  assert.deepEqual(consoleErrors, []);
});
