import { Steady } from './steady.js';

// Granular-Drone: erzeugt aus dem Ausklang eines Klaviersamples einen stehenden Ton.
// Viele kurze, überlappende Körner (80–150 ms) mit Hann-Hüllkurve und zufälliger Leseposition.

const GRAIN_MIN = 0.08;      // s
const GRAIN_MAX = 0.15;      // s
const HOP = 0.024;           // mittlerer Abstand der Kornstarts, s (≈ 4.8-fache Überlappung)
const LOOKAHEAD = 0.12;      // s, so weit im Voraus werden Körner geplant
const TICK_MS = 25;
const GLIDE = 0.22;          // s, Übergang bei Halbtonschritt
const TARGET_RMS = 0.16;
const CURVE_LEN = 64;
const SOUND_FADE = 0.5;      // s, Überblendung beim Wechsel körnig ↔ ruhig

const HANN = (() => {
  const c = new Float32Array(CURVE_LEN);
  for (let i = 0; i < CURVE_LEN; i++) c[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (CURVE_LEN - 1));
  return c;
})();

// Bei inkohärenter Überlagerung addieren sich Leistungen: Summe Hann² ≈ 0.375 · Überlappung
const GRAIN_NORM = 1 / Math.sqrt(0.375 * (((GRAIN_MIN + GRAIN_MAX) / 2) / HOP));

export const midiToFreq = (m) => 440 * Math.pow(2, (m - 69) / 12);
export const freqToMidi = (f) => 69 + 12 * Math.log2(f / 440);

class Sample {
  constructor(buffer, { midi, freq, skip = 0.3, end, autoTrim = false }) {
    this.buffer = buffer;
    this.freq = freq || midiToFreq(midi);
    this.midi = freqToMidi(this.freq);
    this.skip = Math.min(skip, buffer.duration * 0.5);
    this.end = Math.min(end || buffer.duration - 0.05, buffer.duration - 0.02);
    if (this.end - this.skip < 0.4) this.end = Math.min(buffer.duration - 0.02, this.skip + 0.4);
    // RMS-Hüllkurve in 10-ms-Schritten (Mittel über alle Kanäle), damit jedes Korn gleich laut wird
    this.step = 0.01;
    const sr = buffer.sampleRate;
    const hop = Math.floor(sr * this.step);
    const n = Math.floor(buffer.length / hop);
    const ch = [];
    for (let c = 0; c < buffer.numberOfChannels; c++) ch.push(buffer.getChannelData(c));
    this.rms = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      let s = 0;
      for (const d of ch) for (let i = k * hop; i < (k + 1) * hop; i++) s += d[i] * d[i];
      this.rms[k] = Math.sqrt(s / (hop * ch.length));
    }
    if (autoTrim) {
      // Ende dort, wo der Ausklang unter ~-30 dB des Maximums im Nutzbereich fällt
      let peak = 0;
      for (let k = Math.floor(this.skip / this.step); k < n; k++) peak = Math.max(peak, this.rms[k]);
      let last = n - 1;
      while (last > 0 && this.rms[last] < peak * 0.03) last--;
      this.end = Math.max(this.skip + 0.4, Math.min(this.end, last * this.step));
    }
  }

  gainFor(offset, len) {
    const a = Math.floor(offset / this.step);
    const b = Math.max(a + 1, Math.ceil((offset + len) / this.step));
    let s = 0, n = 0;
    for (let k = a; k < b && k < this.rms.length; k++) { s += this.rms[k] * this.rms[k]; n++; }
    const r = Math.sqrt(s / Math.max(n, 1));
    return Math.min(TARGET_RMS / Math.max(r, 1e-4), 40);
  }
}

class Voice {
  constructor(engine, level) {
    this.engine = engine;
    this.level = level;
    this.from = 220; this.to = 220; this.t0 = 0; this.t1 = 0;
    this.next = 0;
  }
  freqAt(t) {
    if (t >= this.t1) return this.to;
    if (t <= this.t0) return this.from;
    const p = (t - this.t0) / (this.t1 - this.t0);
    return this.from * Math.pow(this.to / this.from, p);
  }
  setFreq(f, glide) {
    const now = this.engine.ctx.currentTime;
    if (!glide) { this.from = this.to = f; this.t0 = this.t1 = now; return; }
    this.from = this.freqAt(now); this.to = f; this.t0 = now; this.t1 = now + glide;
  }
}

export class Drone {
  constructor() {
    this.ctx = null;
    this.samples = [];
    this.voices = [];
    this.timer = null;
    this.playing = false;
    this._stopTimeout = null;
    this.volume = 0.7;
    this.sound = 'grain';      // 'grain' (Granular) oder 'steady' (Sägezahn + Tiefpass)
    this.brightness = 0.5;
    this._grainsUntil = 0;
  }

  /** Erzeugt den AudioContext (startet auf iOS 'suspended', bis unlock() im Tipp läuft). */
  create() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC({ latencyHint: 'playback' });
      const ctx = this.ctx;
      this.master = ctx.createGain(); this.master.gain.value = 0;
      this.vol = ctx.createGain(); this.vol.gain.value = this.volume;
      this.comp = ctx.createDynamicsCompressor();
      this.comp.threshold.value = -10; this.comp.knee.value = 8; this.comp.ratio.value = 3;
      this.comp.attack.value = 0.05; this.comp.release.value = 0.4;
      this.master.connect(this.vol).connect(this.comp).connect(ctx.destination);
      this.voices = [new Voice(this, 1.0), new Voice(this, 0.82)];
      // zwei Klangquellen, je mit eigenem Bus zum Überblenden
      this.grainBus = ctx.createGain();
      this.steadyBus = ctx.createGain();
      this.grainBus.gain.value = this.sound === 'grain' ? 1 : 0;
      this.steadyBus.gain.value = this.sound === 'steady' ? 1 : 0;
      this.grainBus.connect(this.master);
      this.steadyBus.connect(this.master);
      this.steady = new Steady(ctx, this.steadyBus);
      this.steady.setBrightness(this.brightness);
    }
    return this.ctx;
  }

  /** Muss synchron in einem Tipp-Handler aufgerufen werden (iOS). */
  unlock() {
    const ctx = this.create();
    if (ctx.state !== 'running') ctx.resume();
    // kurzer stiller Buffer: weckt die Audio-Hardware auf iOS
    const s = ctx.createBufferSource(); s.buffer = ctx.createBuffer(1, 1, 22050);
    s.connect(ctx.destination); s.start();
  }

  async loadSamples(entries) {
    // entries: [{ data: ArrayBuffer, midi?, freq?, skip?, end? }]
    const decoded = await Promise.all(entries.map((e) => this._decode(e.data.slice(0))));
    this.samples = decoded.map((buf, i) => new Sample(buf, entries[i])).sort((a, b) => a.midi - b.midi);
  }

  _decode(ab) {
    return new Promise((res, rej) => this.ctx.decodeAudioData(ab, res, rej));
  }

  decode(ab) { return this._decode(ab); }

  get ready() { return this.sound === 'steady' || this.samples.length > 0; }

  /** Klang wählen: 'grain' oder 'steady'. Blendet weich über, auch während der Ton läuft. */
  setSound(sound) {
    if (sound === this.sound) return;
    this.sound = sound;
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const fade = this.playing ? SOUND_FADE : 0.02;
    for (const [bus, on] of [[this.grainBus, sound === 'grain'], [this.steadyBus, sound === 'steady']]) {
      bus.gain.cancelScheduledValues(now);
      bus.gain.setValueAtTime(bus.gain.value, now);
      bus.gain.setTargetAtTime(on ? 1 : 0, now, fade / 4);
    }
    // Körner beim Ausblenden noch weiterlaufen lassen
    if (sound === 'steady') this._grainsUntil = now + fade * 1.5;
  }

  setBrightness(b) {
    this.brightness = b;
    this.steady?.setBrightness(b);
  }

  setVolume(v) {
    this.volume = v;
    if (this.vol) this.vol.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
  }

  /** Setzt beide Frequenzen; glide=true für weichen Übergang. */
  setFreqs(lower, upper, glide = true) {
    if (!this.ctx) return;
    const g = glide && this.playing ? GLIDE : 0;
    this.voices[0].setFreq(lower, g);
    this.voices[1].setFreq(upper, g);
    this.steady.setFreqs(lower, upper, g);
  }

  start(fade = 1.8) {
    if (!this.ready) return;
    clearTimeout(this._stopTimeout);
    const now = this.ctx.currentTime;
    if (!this.timer) {
      this.voices.forEach((v) => (v.next = now + 0.03 + Math.random() * HOP));
      this.timer = setInterval(() => this._tick(), TICK_MS);
      this._tick();
    }
    const g = this.master.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.setTargetAtTime(1, now + 0.02, fade / 3);
    this.playing = true;
  }

  stop(fade = 1.2) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const g = this.master.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.setTargetAtTime(0, now, fade / 4);
    this.playing = false;
    clearTimeout(this._stopTimeout);
    this._stopTimeout = setTimeout(() => {
      if (!this.playing) { clearInterval(this.timer); this.timer = null; }
    }, fade * 1000 + 600);
  }

  _pick(f) {
    const m = freqToMidi(f);
    let best = this.samples[0];
    for (const s of this.samples) if (Math.abs(s.midi - m) < Math.abs(best.midi - m)) best = s;
    return best;
  }

  _tick() {
    const ctx = this.ctx;
    const horizon = ctx.currentTime + LOOKAHEAD;
    if (!this.samples.length || (this.sound !== 'grain' && ctx.currentTime > this._grainsUntil)) return;
    for (const v of this.voices) {
      // nach einer Pause (z. B. Hintergrund) nicht alle verpassten Körner nachholen
      if (v.next < ctx.currentTime - 0.05) v.next = ctx.currentTime + 0.01;
      while (v.next < horizon) {
        this._grain(v, v.next);
        v.next += HOP * (0.75 + Math.random() * 0.5);
      }
    }
  }

  _grain(v, t) {
    const ctx = this.ctx;
    const f = v.freqAt(t);
    const s = this._pick(f);
    const rate = f / s.freq;
    const dur = GRAIN_MIN + Math.random() * (GRAIN_MAX - GRAIN_MIN);
    const len = dur * rate; // verbrauchte Sample-Zeit
    const lo = s.skip, hi = Math.max(s.skip, s.end - len);
    const off = lo + Math.random() * (hi - lo);
    const amp = v.level * GRAIN_NORM * s.gainFor(off, len);

    const src = ctx.createBufferSource();
    src.buffer = s.buffer;
    src.playbackRate.value = rate;
    const env = ctx.createGain();
    env.gain.value = 0;
    const curve = new Float32Array(CURVE_LEN);
    for (let i = 0; i < CURVE_LEN; i++) curve[i] = HANN[i] * amp;
    env.gain.setValueCurveAtTime(curve, t, dur);
    let node = src.connect(env);
    if (ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = (Math.random() * 2 - 1) * 0.35;
      node = node.connect(p);
    }
    node.connect(this.grainBus);
    src.start(t, off);
    src.stop(t + dur + 0.01);
  }
}
