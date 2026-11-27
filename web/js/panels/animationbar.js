// Playback controls for the diagram animation (as HopsanGUI's animation widget):
//   replay of the last results: play/pause, rewind, time slider, speed (simulated s per real s)
//   real-time: the model simulates live; adjustable/switchable parts drive its inputs
import { $ } from '../dom.js';
import { Animator } from '../animation.js';
import { fmt } from '../plot.js';

const nextFrame = () => new Promise(r => requestAnimationFrame(r));
const MAX_LAG = 0.05;   // real seconds of simulation per frame before slowing down (keeps the page responsive)

export function createAnimationBar({ store, sim, getDiagram, messages }) {
  let animator = null, playing = false, simTime = 0, lastFrame = 0, realtime = false, session = 0;
  const bar = $('anim-bar'), slider = $('anim-slider'), play = $('anim-play'), timeLabel = $('anim-time'), speedInput = $('anim-speed');
  const rtButton = $('anim-realtime');

  const speed = () => { const s = parseFloat(speedInput.value); return Number.isFinite(s) && s > 0 ? s : 1; };
  const indexAt = t => {
    const time = store.results.time;
    let lo = 0, hi = time.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; time[mid] <= t ? lo = mid : hi = mid - 1; }
    return lo;
  };
  const setPlaying = on => { playing = on; play.innerHTML = on ? '&#10073;&#10073;' : '&#9654;'; };

  // ---- replay ----
  function show(i) {
    animator.show(i);
    slider.value = animator.index;
    timeLabel.textContent = `${fmt(animator.timeAt(animator.index), 4)} s`;
  }
  async function replayLoop() {
    lastFrame = performance.now();
    while (playing && animator && !realtime) {
      const now = await nextFrame();
      if (!playing || !animator || realtime) break;
      simTime += (now - lastFrame) / 1000 * speed();
      lastFrame = now;
      const end = store.results.time.at(-1);
      if (simTime >= end) { simTime = end; setPlaying(false); }
      show(indexAt(simTime));
    }
  }

  // ---- real-time ----
  async function realtimeLoop(id) {
    lastFrame = performance.now();
    while (playing && session === id) {
      const now = await nextFrame();
      if (!playing || session !== id) break;
      simTime += Math.min(MAX_LAG, (now - lastFrame) / 1000) * speed();
      lastFrame = now;
      let res;
      try { res = await sim.rtStep(simTime, animator.inputValues()); } catch { break; }
      if (session !== id) break;
      if (!res.ok) { messages.error('The model stopped the real-time simulation.'); setPlaying(false); break; }
      animator.setLive(res.values);
      animator.show();
      timeLabel.textContent = `${fmt(res.time, 4)} s`;
    }
  }
  async function startRealtime() {
    const id = ++session;
    const s = store.model.simTime;
    const opts = { startTime: +s.start, stopTime: +s.stop, timestep: +s.timestep };
    const res = await sim.rtStart(store.model.serialize(), opts, animator.nodeList());
    if (session !== id) return;
    if (!res.ok) { messages.add([ { type: 'error', text: 'Could not start the real-time simulation.' }, ...res.messages ], true); stop(); return; }
    simTime = opts.startTime;
    setPlaying(true);
    realtimeLoop(id);
  }

  // ---- lifecycle ----
  function start(mode = store.results?.time?.length ? 'replay' : 'realtime') {
    stop();
    realtime = mode === 'realtime';
    const diagram = getDiagram();
    animator = new Animator({ diagram, model: store.model, results: realtime ? null : store.results,
      appearance: store.appearance, ifaces: store.ifaces, realtime });
    diagram.animating = true;
    diagram.select();
    bar.hidden = false;
    slider.disabled = realtime;
    rtButton.classList.toggle('active', realtime);
    rtButton.title = realtime ? 'Back to replaying the last results' : 'Simulate live: drag adjustable parts and click switches to drive the model';
    if (realtime) {
      timeLabel.textContent = '0 s';
      animator.setLive(new Float64Array(animator.slots.length));
      animator.show();
      startRealtime();
    } else {
      slider.max = String(animator.length - 1);
      simTime = store.results.time[0];
      show(0);
      setPlaying(true);
      replayLoop();
    }
  }
  function stop() {
    if (!animator) return;
    session++;
    setPlaying(false);
    if (realtime) sim.rtStop().catch(() => {});
    const diagram = getDiagram();
    diagram.animating = false;
    animator.stop();
    animator = null;
    bar.hidden = true;
  }

  play.addEventListener('click', () => {
    if (playing) { setPlaying(false); return; }
    setPlaying(true);
    if (realtime) realtimeLoop(session);
    else {
      if (animator.index >= animator.length - 1) simTime = store.results.time[0];
      replayLoop();
    }
  });
  $('anim-rewind').addEventListener('click', () => {
    if (realtime) start('realtime');
    else { simTime = store.results.time[0]; show(0); }
  });
  rtButton.addEventListener('click', () => {
    if (realtime && !store.results?.time?.length) { messages.error('Simulate the model first to replay its results.'); return; }
    start(realtime ? 'replay' : 'realtime');
  });
  $('anim-exit').addEventListener('click', stop);
  slider.addEventListener('input', () => { setPlaying(false); show(+slider.value); simTime = animator.timeAt(animator.index); });
  // Any change to the model or results ends the animation
  for (const ev of [ 'model', 'edited', 'results' ]) store.on(ev, stop);

  return { start, stop, get active() { return !!animator; } };
}
