// Erzeugt synthetische Klavier-Platzhalter-Samples (kein Download nötig).
// Aufruf: node tools/make_samples.mjs
// Später einfach durch echte Klaviersamples ersetzen (gleiche Dateinamen oder samples.json anpassen).
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'samples');
const SR = 44100;
const DUR = 4.0;

const NOTES = [
  { name: 'C2', midi: 36 },
  { name: 'C3', midi: 48 },
  { name: 'C4', midi: 60 },
  { name: 'C5', midi: 72 },
];

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function piano(f, seed) {
  const rnd = mulberry32(seed);
  const N = Math.floor(SR * DUR);
  const out = new Float64Array(N);
  const B = 0.0004;                       // Inharmonizität der Saite
  const detune = [-1.1, 0, 0.9];          // Cent – drei Saiten pro Ton, leichte Schwebung
  const P = Math.min(40, Math.floor(6000 / f));
  const tau1 = 4.0 * Math.sqrt(261.63 / f);
  for (let n = 1; n <= P; n++) {
    const fn = f * n * Math.sqrt(1 + B * n * n);
    const strike = Math.abs(Math.sin(Math.PI * n / 7.3)) + 0.12; // Anschlagpunkt ~1/7
    const amp = strike / Math.pow(n, 1.15);
    const tau = tau1 / (1 + 0.28 * (n - 1));
    for (const c of detune) {
      const w = 2 * Math.PI * fn * Math.pow(2, (c + (rnd() - 0.5) * 0.4) / 1200) / SR;
      const ph = rnd() * 2 * Math.PI;
      const a = amp / detune.length;
      for (let i = 0; i < N; i++) {
        const t = i / SR;
        const env = 0.65 * Math.exp(-t / (tau * 0.22)) + 0.35 * Math.exp(-t / tau);
        out[i] += a * env * Math.sin(w * i + ph);
      }
    }
  }
  // Anschlag: weicher Attack + kurzer Hammer-Geräuschanteil (wird im Drone ohnehin übersprungen)
  let lp = 0;
  for (let i = 0; i < N; i++) {
    const t = i / SR;
    lp += 0.2 * ((rnd() * 2 - 1) - lp);
    out[i] = out[i] * (1 - Math.exp(-t / 0.002)) + lp * 0.08 * Math.exp(-t / 0.015);
  }
  // Ende ausblenden
  const fadeN = Math.floor(0.05 * SR);
  for (let i = 0; i < fadeN; i++) out[N - 1 - i] *= i / fadeN;
  let peak = 0;
  for (let i = 0; i < N; i++) peak = Math.max(peak, Math.abs(out[i]));
  for (let i = 0; i < N; i++) out[i] *= 0.9 / peak;
  return { data: out, rootFreq: f * Math.sqrt(1 + B) };
}

function wav16(data) {
  const buf = Buffer.alloc(44 + data.length * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + data.length * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(data.length * 2, 40);
  for (let i = 0; i < data.length; i++) {
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(data[i] * 32767))), 44 + i * 2);
  }
  return buf;
}

const manifest = { samples: [] };
NOTES.forEach((n, k) => {
  const f = 440 * Math.pow(2, (n.midi - 69) / 12);
  const { data, rootFreq } = piano(f, 1234 + k);
  const file = `piano-${n.name}.wav`;
  writeFileSync(join(OUT, file), wav16(data));
  manifest.samples.push({ file, midi: n.midi, freq: +rootFreq.toFixed(3), skip: 0.3, end: 3.2 });
  console.log('wrote', file);
});
writeFileSync(join(OUT, 'samples.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log('wrote samples.json');
