// Tonhöhenerkennung (YIN) für Stimme und für das Bestimmen des Grundtons eigener Samples.

/** YIN auf einem Block. Liefert {freq, clarity} oder null. */
export function yin(buf, sr, { threshold = 0.15, minF = 60, maxF = 1100 } = {}) {
  const W = Math.floor(buf.length / 2);
  const maxTau = Math.min(W - 1, Math.floor(sr / minF));
  const minTau = Math.max(2, Math.floor(sr / maxF));
  const d = new Float32Array(maxTau + 2);
  for (let tau = 1; tau <= maxTau + 1; tau++) {
    let s = 0;
    for (let i = 0; i < W; i++) { const x = buf[i] - buf[i + tau]; s += x * x; }
    d[tau] = s;
  }
  const c = new Float32Array(maxTau + 2);
  c[0] = 1;
  let run = 0;
  for (let tau = 1; tau <= maxTau + 1; tau++) { run += d[tau]; c[tau] = run ? (d[tau] * tau) / run : 1; }
  let tau = -1;
  for (let t = minTau; t <= maxTau; t++) {
    if (c[t] < threshold) {
      while (t + 1 <= maxTau && c[t + 1] < c[t]) t++;
      tau = t; break;
    }
  }
  if (tau < 0) return null;
  const x0 = c[tau - 1], x1 = c[tau], x2 = c[tau + 1];
  const den = x0 - 2 * x1 + x2;
  const better = den ? tau + (x0 - x2) / (2 * den) : tau;
  return { freq: sr / better, clarity: 1 - x1 };
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

/**
 * Hört über das Mikrofon zu, bis ein stabiler Ton ~1.2 s gehalten wurde.
 * ctx muss im Tipp-Handler erzeugt worden sein. onLive(freq|null) für Live-Anzeige.
 * Gibt {promise, cancel} zurück; promise liefert die Frequenz in Hz.
 */
export function listen(ctx, stream, { onLive, needSeconds = 1.2, timeout = 9000 } = {}) {
  const src = ctx.createMediaStreamSource(stream);
  const an = ctx.createAnalyser();
  an.fftSize = 2048;
  src.connect(an);
  const buf = new Float32Array(an.fftSize);
  const frameDt = 0.04;
  const need = Math.round(needSeconds / frameDt);
  let hits = []; // log2-Frequenzen der aktuellen stabilen Phrase
  let timer, to, done = false, cancel = () => {};

  const promise = new Promise((resolve, reject) => {
    const finish = (err, val) => {
      if (done) return; done = true;
      clearInterval(timer); clearTimeout(to);
      try { src.disconnect(); } catch {}
      err ? reject(err) : resolve(val);
    };
    timer = setInterval(() => {
      an.getFloatTimeDomainData(buf);
      let e = 0; for (let i = 0; i < buf.length; i++) e += buf[i] * buf[i];
      const rms = Math.sqrt(e / buf.length);
      const r = rms > 0.006 ? yin(buf, ctx.sampleRate) : null;
      if (!r || r.clarity < 0.8) { onLive?.(null, hits.length / need); if (hits.length) hits.pop(); return; }
      const l = Math.log2(r.freq);
      if (hits.length >= 4) {
        const m = median(hits);
        if (Math.abs(l - m) > 1.2 / 12) hits = []; // anderer Ton: neu anfangen
      }
      hits.push(l);
      onLive?.(r.freq, Math.min(1, hits.length / need));
      if (hits.length >= need) {
        const tail = hits.slice(Math.floor(hits.length * 0.25)); // Einschwingen ignorieren
        finish(null, Math.pow(2, median(tail)));
      }
    }, frameDt * 1000);
    to = setTimeout(() => finish(new Error('timeout')), timeout);
    cancel = () => finish(new Error('cancelled'));
  });
  return { promise, cancel: () => cancel() };
}

/** Grundton eines AudioBuffers im Bereich [from, to] s bestimmen. */
export function detectBufferPitch(buffer, from, to) {
  const d = buffer.getChannelData(0);
  const sr = buffer.sampleRate;
  const N = 4096;
  const out = [];
  const tmp = new Float32Array(N);
  for (let t = from; t + N / sr < to; t += 0.1) {
    const i0 = Math.floor(t * sr);
    for (let i = 0; i < N; i++) tmp[i] = d[i0 + i] || 0;
    const r = yin(tmp, sr, { minF: 30, maxF: 2000, threshold: 0.12 });
    if (r && r.clarity > 0.85) out.push(Math.log2(r.freq));
  }
  return out.length >= 3 ? Math.pow(2, median(out)) : null;
}
