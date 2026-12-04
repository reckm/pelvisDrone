// Ruhiger Drone: pro Stimme ein Sägezahn durch einen sanften Tiefpass (24 dB/Oktave, ohne Resonanz).
// Kein Vibrato, keine Verstimmung, kein Zufall – der Ton steht vollkommen still.
// Der Filter folgt der Tonhöhe (fester Obertonfaktor), damit jede Lage gleich hell klingt.

const TARGET_RMS = 0.15;   // ungefähr so laut wie eine Granular-Stimme
const Q = Math.SQRT1_2;    // Butterworth: kein Buckel an der Grenzfrequenz
const K_MIN = 1, K_MAX = 24;

/** Helligkeit 0..1 → Grenzfrequenz als Vielfaches des Grundtons (logarithmisch, 0.5 ≈ 4.9). */
export const brightnessToHarmonic = (b) => K_MIN * Math.pow(K_MAX / K_MIN, Math.min(1, Math.max(0, b)));

// Effektivwert eines Sägezahns (Spitze 1) nach zwei Butterworth-Tiefpässen mit Grenze bei k · Grundton
function filteredSawRms(k) {
  let s = 0;
  for (let n = 1; n <= 200; n++) {
    const x = n / k;
    const h2 = 1 / Math.pow(1 + x * x * x * x, 2);
    s += (2 / (Math.PI * Math.PI * n * n)) * h2;
  }
  return Math.sqrt(s);
}

class SteadyVoice {
  constructor(ctx, out, level, pan) {
    this.ctx = ctx;
    this.level = level;
    this.freq = 220;
    this.osc = ctx.createOscillator();
    this.osc.type = 'sawtooth';
    this.osc.frequency.value = this.freq;
    this.f1 = ctx.createBiquadFilter();
    this.f2 = ctx.createBiquadFilter();
    for (const f of [this.f1, this.f2]) { f.type = 'lowpass'; f.Q.value = Q; }
    this.gain = ctx.createGain();
    let node = this.osc.connect(this.f1).connect(this.f2).connect(this.gain);
    if (ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      node = node.connect(p);
    }
    node.connect(out);
    this.osc.start();
  }

  _cutoff(k) { return Math.min(this.freq * k, this.ctx.sampleRate * 0.45); }

  set(freq, k, glide) {
    const now = this.ctx.currentTime;
    this.freq = freq;
    const params = [[this.osc.frequency, freq], [this.f1.frequency, this._cutoff(k)], [this.f2.frequency, this._cutoff(k)]];
    for (const [p, v] of params) {
      p.cancelScheduledValues(now);
      if (glide) { p.setValueAtTime(p.value, now); p.setTargetAtTime(v, now, glide / 4); }
      else p.setValueAtTime(v, now);
    }
  }

  setGain(g, now, tau) {
    this.gain.gain.cancelScheduledValues(now);
    this.gain.gain.setTargetAtTime(g * this.level, now, tau);
  }
}

export class Steady {
  constructor(ctx, out) {
    this.ctx = ctx;
    this.k = brightnessToHarmonic(0.5);
    this.voices = [new SteadyVoice(ctx, out, 1.0, -0.12), new SteadyVoice(ctx, out, 0.82, 0.12)];
    this._applyGain(0);
  }

  setFreqs(lower, upper, glide) {
    this.voices[0].set(lower, this.k, glide);
    this.voices[1].set(upper, this.k, glide);
  }

  setBrightness(b) {
    this.k = brightnessToHarmonic(b);
    const now = this.ctx.currentTime;
    for (const v of this.voices) {
      const c = v._cutoff(this.k);
      for (const f of [v.f1, v.f2]) {
        f.frequency.cancelScheduledValues(now);
        f.frequency.setTargetAtTime(c, now, 0.04);
      }
    }
    this._applyGain(0.04);
  }

  _applyGain(tau) {
    const g = TARGET_RMS / filteredSawRms(this.k);
    const now = this.ctx.currentTime;
    for (const v of this.voices) {
      if (tau) v.setGain(g, now, tau);
      else v.gain.gain.value = g * v.level;
    }
  }
}
