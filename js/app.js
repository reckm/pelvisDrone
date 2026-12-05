import { Drone, midiToFreq, freqToMidi } from './granular.js';
import { listen, detectBufferPitch } from './pitch.js';

const APP_VERSION = '2.3.0';
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const SVGNS = 'http://www.w3.org/2000/svg';
const app = $('#app');

// ---------- Musik ----------
const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B', 'H'];
// Intervall-Kürzel: k = klein, g = gross, tr = Tritonus
const LABELS = ['1', 'k2', 'g2', 'k3', 'g3', '4', 'tr', '5', 'k6', 'g6', 'k7', 'g7', 'oct', 'k9', 'g9', 'k10', 'g10', '11', 'tr', '12', 'k13', 'g13', 'k14', 'g14', '2oct'];
const MAX_INTERVAL = LABELS.length - 1;
// Einfache Frequenzverhältnisse (oben:unten) für die Lissajous-Figur – dissonante Intervalle werden unruhiger
const RATIOS = [[1, 1], [16, 15], [9, 8], [6, 5], [5, 4], [4, 3], [7, 5], [3, 2], [8, 5], [5, 3], [9, 5], [15, 8],
  [2, 1], [32, 15], [9, 4], [12, 5], [5, 2], [8, 3], [14, 5], [3, 1],
  [16, 5], [10, 3], [18, 5], [15, 4], [4, 1]];
const MIN_MIDI = 28, MAX_MIDI = 84;

function noteHTML(m, withCents) {
  const n = Math.round(m);
  const cents = Math.round((m - n) * 100);
  const name = NAMES[((n % 12) + 12) % 12];
  const ct = withCents && cents ? `<span class="ct">${cents > 0 ? '+' : '−'}${Math.abs(cents)}</span>` : '';
  return `${name}<sub>${Math.floor(n / 12) - 1}</sub>${ct}`;
}
const noteText = (m) => { const n = Math.round(m); return NAMES[((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1); };

// ---------- Einstellungen ----------
const DEFAULTS = { intervalMode: 'fixed', fixedInterval: 12, quantize: true, volume: 0.7, manualOctave: 3, sound: 'grain', brightness: 0.5, just: false };
const settings = (() => {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('drone.settings') || '{}') }; }
  catch { return { ...DEFAULTS }; }
})();
if (settings.fixedInterval > MAX_INTERVAL) settings.fixedInterval = 12;
const save = () => localStorage.setItem('drone.settings', JSON.stringify(settings));

// ---------- Zustand ----------
const drone = new Drone();
drone.volume = settings.volume;
drone.sound = settings.sound === 'steady' ? 'steady' : 'grain';
drone.brightness = settings.brightness;
const state = { baseMidi: null, interval: settings.fixedInterval, listening: null, lctx: null, quantized: true };

// ---------- iOS: Stummschalter, Wach halten ----------
function setSession(type) {
  try { if (navigator.audioSession) navigator.audioSession.type = type; } catch {}
}
let silentEl = null;
function bypassSilentSwitch() {
  if (navigator.audioSession) { if (!app.classList.contains('listening')) setSession('playback'); return; }
  if (!silentEl) {
    const sr = 8000, n = sr / 2, b = new ArrayBuffer(44 + n * 2), v = new DataView(b);
    const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    w(36, 'data'); v.setUint32(40, n * 2, true);
    silentEl = new Audio(URL.createObjectURL(new Blob([b], { type: 'audio/wav' })));
    silentEl.loop = true;
    silentEl.setAttribute('x-webkit-airplay', 'deny');
  }
  silentEl.play().catch(() => {});
}

// Der Bildschirm bleibt an, solange die App offen ist.
// iOS lehnt die Sperre ohne Tipp oft ab oder gibt sie beim Umschalten aufs Mikrofon wieder frei:
// darum bei jeder Berührung, nach jeder Freigabe und beim Zurückkehren erneut anfordern.
let wakeLock = null, wakePending = false;
const keepVideo = $('#keepawake');
async function keepAwake() {
  if (document.hidden || wakeLock || wakePending) return;
  if ('wakeLock' in navigator) {
    wakePending = true;
    try {
      const lock = await navigator.wakeLock.request('screen');
      wakeLock = lock;
      lock.addEventListener('release', () => {
        if (wakeLock === lock) wakeLock = null;
        if (!document.hidden) keepAwake();
      });
      keepVideo.pause();
      return;
    } catch {} finally { wakePending = false; }
  }
  // Rückfall (ältere iOS, oder Sperre abgelehnt): stummes Video in Schleife
  keepVideo.play().catch(() => {});
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) keepAwake(); });
for (const ev of ['touchend', 'click']) document.addEventListener(ev, keepAwake, { capture: true });
keepAwake();

// ---------- Samples ----------
const USER_CACHE = 'drone-user';
const USER_KEY = './user-sample';

async function loadDefaultSamples() {
  const man = await fetch('samples/samples.json').then((r) => r.json());
  const entries = await Promise.all(man.samples.map(async (s) => ({
    ...s, data: await fetch('samples/' + s.file).then((r) => r.arrayBuffer()),
  })));
  await drone.loadSamples(entries);
  $('#sample-status').textContent = 'Klavier';
}

async function loadUserSample() {
  if (!('caches' in window)) return false;
  const c = await caches.open(USER_CACHE);
  const r = await c.match(USER_KEY);
  if (!r) return false;
  const meta = JSON.parse(r.headers.get('x-meta') || '{}');
  await drone.loadSamples([{ data: await r.arrayBuffer(), freq: meta.freq, skip: meta.skip ?? 0.3, autoTrim: true }]);
  $('#sample-status').textContent = `${meta.name || 'eigenes Sample'} · ${noteText(freqToMidi(meta.freq))}`;
  return true;
}

async function loadSamples() {
  drone.create();
  try { if (await loadUserSample()) return; } catch (e) { console.warn(e); }
  await loadDefaultSamples();
}
const samplesReady = loadSamples().catch((e) => console.error(e));

async function useCustomFile(file) {
  const status = $('#sample-status');
  status.textContent = '…';
  try {
    const ab = await file.arrayBuffer();
    const buf = await drone.decode(ab.slice(0));
    const skip = Math.min(0.3, buf.duration * 0.2);
    let freq = detectBufferPitch(buf, skip, Math.min(buf.duration, skip + 3));
    let note = '';
    if (!freq) { freq = midiToFreq(60); note = ' (Grundton nicht erkannt, C4 angenommen)'; }
    await drone.loadSamples([{ data: ab, freq, skip, autoTrim: true }]);
    if ('caches' in window) {
      const c = await caches.open(USER_CACHE);
      await c.put(USER_KEY, new Response(ab, { headers: { 'x-meta': JSON.stringify({ freq, skip, name: file.name }) } }));
    }
    status.textContent = `${file.name} · ${noteText(freqToMidi(freq))}${note}`;
    applyFreqs(false);
  } catch (e) {
    console.error(e);
    status.textContent = 'Datei konnte nicht gelesen werden.';
  }
}

async function resetSample() {
  if ('caches' in window) await caches.delete(USER_CACHE);
  await loadDefaultSamples();
  applyFreqs(false);
}

// ---------- Bühne: Spirale, Punktkranz, Lissajous ----------
const CX = 195, CY = 195;
const BIG = [0, 5, 7, 12, 19, 24];
const spiralPos = (k) => {
  const a = ((90 + 30 * k) * Math.PI) / 180;
  const r = 112 + 2.4 * k;
  return { x: CX + r * Math.cos(a), y: CY + r * Math.sin(a), a, r };
};

function el(name, attrs, parent) {
  const e = document.createElementNS(SVGNS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent?.appendChild(e);
  return e;
}

function buildStage() {
  let d = '';
  for (let i = 0; i <= MAX_INTERVAL * 4 + 4; i++) {
    const p = spiralPos(i / 4);
    d += `${i ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
  }
  $('#spiral').setAttribute('d', d);

  const ring = $('#ring');
  for (let i = 0; i < 48; i++) {
    const t = (i / 48) * 2 * Math.PI;
    el('circle', { cx: (CX + 76 * Math.cos(t)).toFixed(1), cy: (CY + 94 * Math.sin(t)).toFixed(1), r: 1.6 }, ring);
  }

  const nodes = $('#nodes');
  for (let k = 0; k <= MAX_INTERVAL; k++) {
    const p = spiralPos(k);
    const g = el('g', { class: 'node', 'data-k': k }, nodes);
    el('circle', { class: 'glow', cx: p.x, cy: p.y, r: 20 }, g);
    el('circle', { class: 'dot', cx: p.x, cy: p.y, r: BIG.includes(k) ? 7 : 5 }, g);
    const at = (lr) => [(CX + lr * Math.cos(p.a)).toFixed(1), (CY + lr * Math.sin(p.a) + 5).toFixed(1)];
    const t = el('text', {}, g);
    if (k === 12) {
      // Oktave liegt zwischen Prime und Doppeloktave: Beschriftung seitlich
      t.dataset.pos = [(p.x + 22).toFixed(1), (p.y + 5).toFixed(1)].join(',');
      t.dataset.sel = [(p.x + 34).toFixed(1), (p.y + 6).toFixed(1)].join(',');
    } else {
      t.dataset.pos = at(k < 12 ? p.r - 21 : p.r + 20).join(',');
      t.dataset.sel = at(k < 12 ? p.r - 29 : p.r + 29).join(',');
    }
    t.textContent = LABELS[k];
  }
}

function renderNodes() {
  $$('.node').forEach((g) => {
    const k = +g.dataset.k;
    const sel = k === state.interval && state.baseMidi !== null;
    g.classList.toggle('sel', sel);
    g.querySelector('.dot').setAttribute('r', sel ? 12 : BIG.includes(k) ? 7 : 5);
    const t = g.querySelector('text');
    const [x, y] = (sel ? t.dataset.sel : t.dataset.pos).split(',');
    t.setAttribute('x', x); t.setAttribute('y', y);
  });
}

const liss = $('#liss');
let lissPhase = 0, lastFrame = 0;
function drawLiss(now) {
  const dt = Math.min(0.1, (now - lastFrame) / 1000 || 0);
  lastFrame = now;
  lissPhase += dt * 0.35;
  const [p, q] = RATIOS[state.interval] || [1, 1];
  const N = 120 + 30 * Math.max(p, q);
  let d = '';
  for (let i = 0; i <= N; i++) {
    const t = (i / N) * 2 * Math.PI;
    const x = CX + 42 * Math.sin(p * t + lissPhase);
    const y = CY + 60 * Math.sin(q * t);
    d += `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
  }
  liss.setAttribute('d', d);
  if (drone.playing && !document.hidden) requestAnimationFrame(drawLiss);
  else lissRunning = false;
}
let lissRunning = false;
function startLiss() {
  if (lissRunning) return;
  lissRunning = true;
  lastFrame = performance.now();
  requestAnimationFrame(drawLiss);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && drone.playing) startLiss(); });

// ---------- Anzeige ----------
function render() {
  const has = state.baseMidi !== null;
  app.classList.toggle('idle', !has);
  app.classList.toggle('paused', has && !drone.playing);
  if (has && !state.listening) {
    $('#tone-lower').innerHTML = noteHTML(state.baseMidi, !state.quantized);
    // rein gestimmt: Abweichung von der gleichstufigen Stimmung in Cent anzeigen
    $('#tone-upper').innerHTML = noteHTML(upperMidi(), settings.just);
  }
  renderNodes();
}

function bump(dir) {
  for (const id of ['#tone-lower', '#tone-upper']) {
    const e = $(id);
    e.style.setProperty('--dy', `${dir > 0 ? -6 : 6}px`);
    e.classList.remove('bump'); void e.offsetWidth; e.classList.add('bump');
  }
}

// Oberer Ton: gleichstufig oder rein (einfaches Frequenzverhältnis zum Grundton, ohne Schwebung)
function upperFreq() {
  const lo = midiToFreq(state.baseMidi);
  if (!settings.just) return midiToFreq(state.baseMidi + state.interval);
  const [p, q] = RATIOS[state.interval];
  return lo * p / q;
}
const upperMidi = () => freqToMidi(upperFreq());

function applyFreqs(glide = true) {
  if (state.baseMidi === null) return;
  drone.setFreqs(midiToFreq(state.baseMidi), upperFreq(), glide);
  render();
}

// ---------- Ablauf ----------
function startInterval() {
  if (settings.intervalMode === 'random') return 1 + Math.floor(Math.random() * 12);
  return settings.fixedInterval;
}

function unlockAll() {
  drone.unlock();
  bypassSilentSwitch();
}

async function begin(midi, quantized) {
  state.baseMidi = Math.max(MIN_MIDI, Math.min(MAX_MIDI, midi));
  state.quantized = quantized;
  state.interval = startInterval();
  keepAwake();
  await samplesReady;
  if (drone.ctx.state !== 'running') drone.ctx.resume().catch(() => {});
  applyFreqs(false);
  drone.start();
  startLiss();
  render();
}

function play() {
  unlockAll();
  applyFreqs(false);
  drone.start();
  startLiss();
  keepAwake();
  render();
}

function stop() {
  drone.stop();
  render();
}

// auto: beim Öffnen der App ohne Tipp – länger warten, bei Fehlern still bleiben
async function sing({ auto = false } = {}) {
  if (state.lctx) {
    if (auto) return;
    // Beim Öffnen ohne Tipp gestartet: iOS liefert erst nach einer Berührung Mikrofon-Daten.
    // Der erste Tipp aufs Auge gibt das Zuhören frei, statt es abzubrechen; erst ein weiterer bricht ab.
    if (state.autoListen || state.lctx.state !== 'running') {
      state.autoListen = false;
      wakeListening();
      unlockAll();
      return;
    }
    state.listening?.cancel();
    return;
  }
  if (auto && dlg.open) return;
  unlockAll();
  keepAwake();
  if (drone.playing) drone.stop(0.3);
  const AC = window.AudioContext || window.webkitAudioContext;
  const lctx = new AC(); // im Tipp erzeugt, damit er auf iOS läuft
  state.lctx = lctx;
  state.autoListen = auto;
  let stream = null;
  const progress = $('#progress');
  const lower = $('#tone-lower');
  app.classList.add('listening');
  app.classList.add('idle');
  lower.textContent = '·';
  const eyeRing = $('#eye-ring');
  progress.style.strokeDasharray = '0 1';
  eyeRing.style.strokeDasharray = '0 1';
  try {
    setSession('play-and-record');
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    // nicht warten: ohne Tipp bleibt resume() auf iOS hängen, bis jemand den Bildschirm berührt
    const showWaiting = () => app.classList.toggle('waiting', state.lctx === lctx && lctx.state !== 'running');
    lctx.onstatechange = showWaiting;
    showWaiting();
    if (lctx.state !== 'running') lctx.resume().catch(() => {});
    const l = listen(lctx, stream, {
      timeout: auto ? 90000 : 9000,
      onLive: (f, p) => {
        progress.style.strokeDasharray = `${p} 1`;
        eyeRing.style.strokeDasharray = `${p} 1`;
        if (f) lower.innerHTML = noteHTML(freqToMidi(f), !settings.quantize);
      },
    });
    state.listening = l;
    const f = await l.promise;
    const m = freqToMidi(f);
    // Solange das Mikrofon offen ist, darf iOS den Audio-Ausgang sicher starten
    drone.ctx?.resume().catch(() => {});
    cleanup();
    begin(settings.quantize ? Math.round(m) : m, settings.quantize);
  } catch (e) {
    cleanup();
    render();
    if (state.baseMidi === null) lower.textContent = '';
    // Kein Mikrofon: Grundton von Hand wählen
    if (!auto && (e.name === 'NotAllowedError' || e.name === 'NotFoundError')) openSettings();
  }
  function cleanup() {
    state.listening = null;
    state.lctx = null;
    state.autoListen = false;
    app.classList.remove('waiting');
    stream?.getTracks().forEach((t) => t.stop());
    lctx.close().catch(() => {});
    setSession('playback');
    app.classList.remove('listening');
  }
}

// Zuhören freigeben, falls iOS den Mikrofon-Kontext noch angehalten hat
function wakeListening() {
  if (state.lctx && state.lctx.state !== 'running') state.lctx.resume().catch(() => {});
}
// Jede Berührung irgendwo (auch auf Knöpfen) gibt ein wartendes Zuhören frei
for (const ev of ['touchend', 'click']) document.addEventListener(ev, wakeListening, { capture: true });

function shift(d) {
  if (state.baseMidi === null) return;
  const next = Math.max(MIN_MIDI, Math.min(MAX_MIDI, state.baseMidi + d));
  if (next === state.baseMidi) return;
  state.baseMidi = next;
  applyFreqs(true);
  bump(d);
}

function chooseInterval(k) {
  if (state.baseMidi === null) return;
  state.interval = k;
  applyFreqs(true);
}

function portalTap() {
  // Zuhören läuft: gleiche Logik wie das Auge (erst freigeben, dann abbrechen)
  if (state.lctx) { sing(); return; }
  if (state.baseMidi === null) { sing(); return; }
  // Ton gestartet, aber iOS hat die Ausgabe noch nicht freigegeben: jetzt freigeben
  if (drone.playing && drone.ctx.state !== 'running') { unlockAll(); return; }
  if (drone.playing) stop(); else play();
}

// ---------- Gesten: wischen = Halbton, tippen = Portal / Intervall ----------
// Auf dem iPhone über Touch-Events: Nur touchend zählt für iOS als echtes Antippen (Audio-Freigabe),
// und preventDefault verhindert Doppeltipp-Zoom und Scrollen.
const stage = $('#stage');
let gesture = null;
const isControl = (t) => t.closest && t.closest('button, input, label, dialog');

function toStage(x, y) {
  const m = stage.getScreenCTM();
  if (!m) return null;
  return new DOMPoint(x, y).matrixTransform(m.inverse());
}

function gestureStart(x, y) { gesture = { x, y, t: performance.now() }; }

function gestureEnd(x, y) {
  if (!gesture) return;
  const g = gesture; gesture = null;
  const dx = x - g.x, dy = y - g.y, dt = performance.now() - g.t;
  if (Math.abs(dy) > 40 && Math.abs(dy) > 1.5 * Math.abs(dx) && dt < 900) {
    unlockAll();
    shift(dy < 0 ? 1 : -1);
    return;
  }
  if (Math.hypot(dx, dy) > 16) return;
  const p = toStage(x, y);
  if (!p) return;
  // Intervall-Knoten zuerst (nächster innerhalb der Reichweite)
  let best = -1, bestD = 26;
  for (let k = 0; k <= MAX_INTERVAL; k++) {
    const s = spiralPos(k);
    const dd = Math.hypot(s.x - p.x, s.y - p.y);
    if (dd < bestD) { bestD = dd; best = k; }
  }
  if (best >= 0) { unlockAll(); chooseInterval(best); return; }
  const ex = (p.x - CX) / 80, ey = (p.y - CY) / 98;
  if (ex * ex + ey * ey <= 1) portalTap();
}

app.addEventListener('touchstart', (e) => {
  if (isControl(e.target)) return;
  e.preventDefault();
  // mehrere Finger oder Handballen: ignorieren
  if (e.touches.length === 1) gestureStart(e.touches[0].clientX, e.touches[0].clientY);
  else gesture = null;
}, { passive: false });
app.addEventListener('touchmove', (e) => { if (!isControl(e.target)) e.preventDefault(); }, { passive: false });
app.addEventListener('touchend', (e) => {
  if (isControl(e.target)) return;
  e.preventDefault();
  if (e.touches.length) { gesture = null; return; }
  const t = e.changedTouches[0];
  if (state.lctx && state.lctx.state !== 'running') state.lctx.resume().catch(() => {});
  gestureEnd(t.clientX, t.clientY);
}, { passive: false });
app.addEventListener('touchcancel', () => { gesture = null; });
// Maus (Mac)
app.addEventListener('mousedown', (e) => { if (!isControl(e.target)) gestureStart(e.clientX, e.clientY); });
app.addEventListener('mouseup', (e) => { if (!isControl(e.target)) gestureEnd(e.clientX, e.clientY); });
// Zoom-Gesten von Safari unterdrücken
document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('dblclick', (e) => e.preventDefault());

// ---------- Einstellungen ----------
const dlg = $('#dlg-settings');
function openSettings() { buildSettings(); dlg.showModal(); }
dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); });

function buildSettings() {
  $('#oct-label').textContent = `Oktave ${settings.manualOctave}`;
  const ng = $('#note-grid');
  ng.innerHTML = '';
  NAMES.forEach((n, pc) => {
    const b = document.createElement('button');
    const midi = (settings.manualOctave + 1) * 12 + pc;
    b.textContent = n;
    b.classList.toggle('sel', state.baseMidi !== null && Math.round(state.baseMidi) === midi);
    b.addEventListener('click', () => { unlockAll(); dlg.close(); begin(midi, true); });
    ng.appendChild(b);
  });

  $$('#interval-seg button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === settings.intervalMode)));
  const ig = $('#fixed-grid');
  ig.hidden = settings.intervalMode !== 'fixed';
  ig.innerHTML = '';
  LABELS.forEach((l, k) => {
    const b = document.createElement('button');
    b.textContent = l;
    b.classList.toggle('sel', k === settings.fixedInterval);
    b.addEventListener('click', () => { settings.fixedInterval = k; save(); buildSettings(); });
    ig.appendChild(b);
  });
  $('#quantize').checked = settings.quantize;
  $('#just').checked = settings.just;
  $$('#sound-seg button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.sound === settings.sound)));
  $('#grain-opts').hidden = settings.sound !== 'grain';
  $('#steady-opts').hidden = settings.sound !== 'steady';
  $('#brightness').value = settings.brightness;
  $('#app-info').textContent = `Pelvis Drone ${APP_VERSION}${navigator.serviceWorker?.controller ? ' · offline bereit' : ''}`;
}

$('#btn-sing').addEventListener('click', sing);
$('#btn-settings').addEventListener('click', openSettings);
$('#oct-down').addEventListener('click', () => { settings.manualOctave = Math.max(1, settings.manualOctave - 1); save(); buildSettings(); });
$('#oct-up').addEventListener('click', () => { settings.manualOctave = Math.min(5, settings.manualOctave + 1); save(); buildSettings(); });
$$('#interval-seg button').forEach((b) => b.addEventListener('click', () => { settings.intervalMode = b.dataset.mode; save(); buildSettings(); }));
$$('#sound-seg button').forEach((b) => b.addEventListener('click', () => {
  settings.sound = b.dataset.sound; save();
  unlockAll();
  drone.setSound(settings.sound);
  buildSettings();
}));
$('#brightness').addEventListener('input', (e) => { settings.brightness = +e.target.value; drone.setBrightness(settings.brightness); save(); });
$('#quantize').addEventListener('change', (e) => { settings.quantize = e.target.checked; save(); });
$('#just').addEventListener('change', (e) => { settings.just = e.target.checked; save(); applyFreqs(true); });
$('#sample-file').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) useCustomFile(f); e.target.value = ''; });
$('#sample-reset').addEventListener('click', resetSample);

const vol = $('#volume');
vol.value = settings.volume;
vol.addEventListener('input', () => { settings.volume = +vol.value; drone.setVolume(settings.volume); save(); });

document.addEventListener('keydown', (e) => {
  if (dlg.open) return;
  if (e.key === 'ArrowUp') { e.preventDefault(); shift(1); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); shift(-1); }
  else if (e.key === 'ArrowRight') chooseInterval(Math.min(MAX_INTERVAL, state.interval + 1));
  else if (e.key === 'ArrowLeft') chooseInterval(Math.max(0, state.interval - 1));
  else if (e.key === ' ') { e.preventDefault(); portalTap(); }
});

buildStage();
render();

// Jede Session beginnt mit Singen: gleich beim Öffnen zuhören
sing({ auto: true });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { state.listening?.cancel(); return; }
  if (!drone.playing) sing({ auto: true });
});

// ---------- Offline ----------
const isDev = ['localhost', '127.0.0.1'].includes(location.hostname);
if ('serviceWorker' in navigator) {
  if (isDev) navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => r.unregister()));
  else if (location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW', e));
}

window.__drone = { drone, state, settings, begin, shift, chooseInterval };
