import { Drone, midiToFreq, freqToMidi } from './granular.js';
import { listen, detectBufferPitch } from './pitch.js';

const APP_VERSION = '1.0.0';
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

// ---------- Musik ----------
const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B', 'H'];
const INTERVALS = [
  [0, 'Prime'], [1, 'kleine Sekunde'], [2, 'grosse Sekunde'], [3, 'kleine Terz'], [4, 'grosse Terz'],
  [5, 'Quarte'], [6, 'Tritonus'], [7, 'Quinte'], [8, 'kleine Sexte'], [9, 'grosse Sexte'],
  [10, 'kleine Septime'], [11, 'grosse Septime'], [12, 'Oktave'], [13, 'kleine None'], [14, 'grosse None'],
  [15, 'kleine Dezime'], [16, 'grosse Dezime'], [17, 'Undezime'], [19, 'Duodezime'],
];
const intervalName = (s) => (INTERVALS.find((i) => i[0] === s) || [, `${s} Halbtöne`])[1];
const MIN_MIDI = 28, MAX_MIDI = 84;

function noteParts(m) {
  const n = Math.round(m);
  const cents = Math.round((m - n) * 100);
  return { name: NAMES[((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1), cents };
}
const centsText = (c) => (c === 0 ? '' : `${c > 0 ? '+' : '−'}${Math.abs(c)} ct`);

// ---------- Einstellungen ----------
const DEFAULTS = { intervalMode: 'fixed', fixedInterval: 12, quantize: true, volume: 0.7, manualOctave: 3 };
const settings = (() => {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('drone.settings') || '{}') }; }
  catch { return { ...DEFAULTS }; }
})();
const save = () => localStorage.setItem('drone.settings', JSON.stringify(settings));

// ---------- Zustand ----------
const drone = new Drone();
drone.volume = settings.volume;
const state = { baseMidi: 48, interval: settings.fixedInterval, listening: null };

// ---------- iOS: Stummschalter, Wach halten ----------
function setSession(type) {
  try { if (navigator.audioSession) navigator.audioSession.type = type; } catch {}
}
let silentEl = null;
function bypassSilentSwitch() {
  if (navigator.audioSession) { setSession('playback'); return; }
  // Ältere iOS: ein laufendes <audio>-Element hebt die Web-Audio-Ausgabe in die Medien-Kategorie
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

let wakeLock = null, wantAwake = false;
const keepVideo = $('#keepawake');
async function setAwake(on) {
  wantAwake = on;
  if (!on) { wakeLock?.release().catch(() => {}); wakeLock = null; keepVideo.pause(); return; }
  if (wakeLock) return;
  if ('wakeLock' in navigator) {
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
      return;
    } catch {}
  }
  keepVideo.play().catch(() => {}); // Fallback: stummes Inline-Video hält den Bildschirm an
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && wantAwake) setAwake(true);
});

// ---------- Samples ----------
const USER_CACHE = 'drone-user';
const USER_KEY = './user-sample';

async function loadDefaultSamples() {
  const man = await fetch('samples/samples.json').then((r) => r.json());
  const entries = await Promise.all(man.samples.map(async (s) => ({
    ...s, data: await fetch('samples/' + s.file).then((r) => r.arrayBuffer()),
  })));
  await drone.loadSamples(entries);
  $('#sample-status').textContent = `Standard-Klavier (${entries.length} Samples)`;
}

async function loadUserSample() {
  if (!('caches' in window)) return false;
  const c = await caches.open(USER_CACHE);
  const r = await c.match(USER_KEY);
  if (!r) return false;
  const meta = JSON.parse(r.headers.get('x-meta') || '{}');
  await drone.loadSamples([{ data: await r.arrayBuffer(), freq: meta.freq, skip: meta.skip ?? 0.3, autoTrim: true }]);
  $('#sample-status').textContent = `Eigenes Sample: ${meta.name || 'Datei'} · Grundton ${noteParts(freqToMidi(meta.freq)).name}`;
  return true;
}

async function loadSamples() {
  drone.create();
  try { if (await loadUserSample()) return; } catch (e) { console.warn(e); }
  await loadDefaultSamples();
}
let samplesReady = loadSamples().catch((e) => {
  console.error(e);
  $('#listen-msg').textContent = 'Klang konnte nicht geladen werden.';
});

async function useCustomFile(file) {
  const status = $('#sample-status');
  status.textContent = 'Lade …';
  try {
    const ab = await file.arrayBuffer();
    const buf = await drone.decode(ab.slice(0));
    const skip = Math.min(0.3, buf.duration * 0.2);
    let freq = detectBufferPitch(buf, skip, Math.min(buf.duration, skip + 3));
    let note = '';
    if (!freq) { freq = midiToFreq(60); note = ' (nicht erkannt, als C4 angenommen)'; }
    await drone.loadSamples([{ data: ab, freq, skip, autoTrim: true }]);
    if ('caches' in window) {
      const c = await caches.open(USER_CACHE);
      await c.put(USER_KEY, new Response(ab, { headers: { 'x-meta': JSON.stringify({ freq, skip, name: file.name }) } }));
    }
    status.textContent = `Eigenes Sample: ${file.name} · Grundton ${noteParts(freqToMidi(freq)).name}${note}`;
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

// ---------- Anzeige ----------
function showScreen(name) {
  $('#screen-start').hidden = name !== 'start';
  $('#screen-play').hidden = name !== 'play';
}

function render() {
  const b = noteParts(state.baseMidi);
  const u = noteParts(state.baseMidi + state.interval);
  $('#note-name').textContent = b.name;
  $('#note-cents').textContent = centsText(b.cents);
  $('#int-name').textContent = intervalName(state.interval);
  $('#upper-name').textContent = `darüber ${u.name}${u.cents ? ' ' + centsText(u.cents) : ''}`;
  const t = $('#btn-toggle');
  t.textContent = drone.playing ? 'Stop' : 'Start';
  t.classList.toggle('off', !drone.playing);
  $('#screen-play').classList.toggle('paused', !drone.playing);
}

function applyFreqs(glide = true) {
  drone.setFreqs(midiToFreq(state.baseMidi), midiToFreq(state.baseMidi + state.interval), glide);
  render();
}

// ---------- Ablauf ----------
function startInterval() {
  if (settings.intervalMode === 'random') return 1 + Math.floor(Math.random() * 12);
  return settings.fixedInterval;
}

/** Neue Session mit gegebenem Grundton. */
async function begin(midi) {
  state.baseMidi = Math.max(MIN_MIDI, Math.min(MAX_MIDI, midi));
  state.interval = startInterval();
  showScreen('play');
  setAwake(true);
  await samplesReady;
  applyFreqs(false);
  drone.start();
  render();
}

/** Im Tipp-Handler: Audio und iOS-Eigenheiten freischalten. */
function unlockAll() {
  drone.unlock();
  bypassSilentSwitch();
}

async function sing() {
  if (state.listening) { state.listening.cancel(); return; }
  unlockAll();
  setAwake(true);
  if (drone.playing) drone.stop(0.3);
  showScreen('start');
  const root = $('#screen-start');
  const msg = $('#listen-msg');
  const ring = $('#sing-ring');
  const AC = window.AudioContext || window.webkitAudioContext;
  const lctx = new AC(); // im Tipp erzeugt, damit er auf iOS läuft
  let stream = null;
  root.classList.add('listening');
  $('#sing-label').textContent = 'Hört zu …';
  $('#sing-hint').textContent = 'Tippen zum Abbrechen';
  msg.textContent = 'Ton singen und halten';
  ring.style.setProperty('--p', 0);
  try {
    setSession('play-and-record');
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    if (lctx.state !== 'running') await lctx.resume().catch(() => {});
    const l = listen(lctx, stream, {
      onLive: (f, p) => {
        ring.style.setProperty('--p', p);
        if (f) {
          const n = noteParts(freqToMidi(f));
          msg.textContent = `${n.name} ${centsText(n.cents)}`;
        }
      },
    });
    state.listening = l;
    const f = await l.promise;
    const m = freqToMidi(f);
    cleanup();
    begin(settings.quantize ? Math.round(m) : m);
  } catch (e) {
    cleanup();
    if (e.message === 'cancelled') msg.textContent = '';
    else if (e.message === 'timeout') msg.textContent = 'Kein stabiler Ton erkannt. Nochmal tippen und etwas länger halten.';
    else msg.textContent = 'Kein Mikrofonzugriff. In den Einstellungen erlauben oder Grundton manuell wählen.';
  }
  function cleanup() {
    state.listening = null;
    stream?.getTracks().forEach((t) => t.stop());
    lctx.close().catch(() => {});
    setSession('playback');
    root.classList.remove('listening');
    $('#sing-label').textContent = 'Singen';
    $('#sing-hint').textContent = 'Tippen, dann Ton halten';
  }
}

function shift(d, btn) {
  state.baseMidi = Math.max(MIN_MIDI, Math.min(MAX_MIDI, state.baseMidi + d));
  applyFreqs(true);
  if (btn) { btn.classList.add('flash'); setTimeout(() => btn.classList.remove('flash'), 160); }
}

function setInterval_(s) {
  state.interval = s;
  applyFreqs(true);
}

function stepInterval(d) {
  const list = INTERVALS.map((i) => i[0]);
  const i = list.indexOf(state.interval);
  const j = Math.max(0, Math.min(list.length - 1, (i < 0 ? list.indexOf(12) : i) + d));
  setInterval_(list[j]);
}

function toggle() {
  unlockAll();
  if (drone.playing) { drone.stop(); }
  else { applyFreqs(false); drone.start(); setAwake(true); }
  render();
}

// ---------- Dialoge ----------
function openDialog(d) { d.showModal(); }
$$('dialog').forEach((d) => {
  d.addEventListener('click', (e) => { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
});

function buildIntervalGrid() {
  const g = $('#interval-grid');
  g.innerHTML = '';
  for (const [s, name] of INTERVALS) {
    const b = document.createElement('button');
    b.innerHTML = `${name}<small>${s} HT</small>`;
    b.classList.toggle('sel', s === state.interval);
    b.addEventListener('click', () => { setInterval_(s); $('#dlg-interval').close(); });
    g.appendChild(b);
  }
}

function buildNoteGrid() {
  const g = $('#note-grid');
  g.innerHTML = '';
  $('#oct-label').textContent = `Oktave ${settings.manualOctave}`;
  NAMES.forEach((n, pc) => {
    const b = document.createElement('button');
    b.textContent = n + settings.manualOctave;
    b.addEventListener('click', () => {
      unlockAll();
      $('#dlg-manual').close();
      begin((settings.manualOctave + 1) * 12 + pc);
    });
    g.appendChild(b);
  });
}

function buildSettings() {
  $$('.seg button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === settings.intervalMode)));
  const sel = $('#fixed-interval');
  if (!sel.options.length) {
    for (const [s, name] of INTERVALS) sel.add(new Option(name, s));
  }
  sel.value = settings.fixedInterval;
  sel.hidden = settings.intervalMode !== 'fixed';
  $('#mode-hint').textContent = settings.intervalMode === 'random'
    ? 'Bei jedem Start ein zufälliges Intervall (kleine Sekunde bis Oktave) – Überraschung.'
    : 'Dieses Intervall erklingt bei jedem Start.';
  $('#quantize').checked = settings.quantize;
  $('#app-info').textContent = `Version ${APP_VERSION} · ${navigator.serviceWorker?.controller ? 'offline bereit' : 'online'}`;
}

// ---------- Ereignisse ----------
$('#btn-sing').addEventListener('click', sing);
$('#btn-resing').addEventListener('click', sing);
$('#btn-manual').addEventListener('click', () => { buildNoteGrid(); openDialog($('#dlg-manual')); });
$('#oct-down').addEventListener('click', () => { settings.manualOctave = Math.max(1, settings.manualOctave - 1); save(); buildNoteGrid(); });
$('#oct-up').addEventListener('click', () => { settings.manualOctave = Math.min(5, settings.manualOctave + 1); save(); buildNoteGrid(); });

// pointerdown statt click: reagiert sofort, auch bei ungenauem Tippen
$('#semi-up').addEventListener('pointerdown', (e) => { e.preventDefault(); shift(1, e.currentTarget); });
$('#semi-down').addEventListener('pointerdown', (e) => { e.preventDefault(); shift(-1, e.currentTarget); });
$('#int-down').addEventListener('click', () => stepInterval(-1));
$('#int-up').addEventListener('click', () => stepInterval(1));
$('#int-name').addEventListener('click', () => { buildIntervalGrid(); openDialog($('#dlg-interval')); });
$('#btn-toggle').addEventListener('click', toggle);

const vol = $('#volume');
vol.value = settings.volume;
vol.addEventListener('input', () => { settings.volume = +vol.value; drone.setVolume(settings.volume); save(); });

$$('.js-settings').forEach((b) => b.addEventListener('click', () => { buildSettings(); openDialog($('#dlg-settings')); }));
$$('.seg button').forEach((b) => b.addEventListener('click', () => { settings.intervalMode = b.dataset.mode; save(); buildSettings(); }));
$('#fixed-interval').addEventListener('change', (e) => { settings.fixedInterval = +e.target.value; save(); });
$('#quantize').addEventListener('change', (e) => { settings.quantize = e.target.checked; save(); });
$('#sample-file').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) useCustomFile(f); e.target.value = ''; });
$('#sample-reset').addEventListener('click', resetSample);

document.addEventListener('keydown', (e) => {
  if ($('#screen-play').hidden || document.querySelector('dialog[open]')) return;
  if (e.key === 'ArrowUp') { e.preventDefault(); shift(1, $('#semi-up')); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); shift(-1, $('#semi-down')); }
  else if (e.key === 'ArrowRight') stepInterval(1);
  else if (e.key === 'ArrowLeft') stepInterval(-1);
  else if (e.key === ' ') { e.preventDefault(); toggle(); }
});

// ---------- Offline ----------
// Auf localhost (Entwicklung am Mac) kein Service Worker, sonst sieht man Änderungen erst beim zweiten Laden.
const isDev = ['localhost', '127.0.0.1'].includes(location.hostname);
if ('serviceWorker' in navigator) {
  if (isDev) navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => r.unregister()));
  else if (location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW', e));
}

// Für Tests in der Konsole
window.__drone = { drone, state, settings, begin, shift };
