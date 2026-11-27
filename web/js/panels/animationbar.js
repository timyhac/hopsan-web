// Playback controls for the diagram animation (as HopsanGUI's animation widget: play, rewind,
// time slider, speed in simulated seconds per real second).
import { $ } from '../dom.js';
import { Animator } from '../animation.js';
import { fmt } from '../plot.js';

export function createAnimationBar({ store, getDiagram, messages }) {
  let animator = null, playing = false, simTime = 0, lastFrame = 0;
  const bar = $('anim-bar'), slider = $('anim-slider'), play = $('anim-play'), timeLabel = $('anim-time'), speedInput = $('anim-speed');

  const speed = () => { const s = parseFloat(speedInput.value); return Number.isFinite(s) && s > 0 ? s : 1; };
  const indexAt = t => {
    const time = store.results.time;
    let lo = 0, hi = time.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; time[mid] <= t ? lo = mid : hi = mid - 1; }
    return lo;
  };
  function show(i) {
    animator.show(i);
    slider.value = animator.index;
    timeLabel.textContent = `${fmt(animator.timeAt(animator.index), 4)} s`;
  }
  function frame(now) {
    if (!playing || !animator) return;
    simTime += (now - lastFrame) / 1000 * speed();
    lastFrame = now;
    const end = store.results.time.at(-1);
    if (simTime >= end) { simTime = end; pause(); }
    show(indexAt(simTime));
    if (playing) requestAnimationFrame(frame);
  }
  function startPlaying() {
    if (animator.index >= animator.length - 1) simTime = store.results.time[0];
    playing = true;
    play.innerHTML = '&#10073;&#10073;';
    lastFrame = performance.now();
    requestAnimationFrame(frame);
  }
  function pause() { playing = false; play.innerHTML = '&#9654;'; }

  function start() {
    if (!store.results?.time?.length) { messages.error('Simulate the model first: the animation replays the simulation results.'); return; }
    stop();
    const diagram = getDiagram();
    animator = new Animator({ diagram, model: store.model, results: store.results, appearance: store.appearance, ifaces: store.ifaces });
    diagram.animating = true;
    diagram.select();
    slider.max = String(animator.length - 1);
    bar.hidden = false;
    simTime = store.results.time[0];
    show(0);
    startPlaying();
  }
  function stop() {
    if (!animator) return;
    pause();
    const diagram = getDiagram();
    diagram.animating = false;
    animator.stop();
    animator = null;
    bar.hidden = true;
  }

  play.addEventListener('click', () => (playing ? pause() : startPlaying()));
  $('anim-rewind').addEventListener('click', () => { simTime = store.results.time[0]; show(0); });
  $('anim-exit').addEventListener('click', stop);
  slider.addEventListener('input', () => { pause(); show(+slider.value); simTime = animator.timeAt(animator.index); });
  // Any change to the model or results ends the animation (it shows the last run of the current model)
  for (const ev of [ 'model', 'edited', 'results' ]) store.on(ev, stop);

  return { start, stop, get active() { return !!animator; } };
}
