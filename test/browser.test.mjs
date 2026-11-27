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

test('no browser console errors', { skip }, () => {
  assert.deepEqual(consoleErrors, []);
});
