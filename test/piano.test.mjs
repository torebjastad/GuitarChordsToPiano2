// The piano model: sound is finite and bounded, and behaves like a piano.
import assert from 'node:assert/strict';
import { renderNote, renderRate, frequency, stretchCents, dampTau } from '../js/piano.js';

const rms = (a, rate, t0, t1) => {
  let s = 0;
  const i0 = Math.round(t0 * rate);
  const i1 = Math.round(t1 * rate);
  for (let i = i0; i < i1; i++) s += a[i] * a[i];
  return Math.sqrt(s / (i1 - i0));
};
const db = (x) => 20 * Math.log10(x);

let slowest = 0;
const decay = {};
for (const m of [21, 33, 45, 57, 60, 69, 81, 93, 108]) {
  const rate = renderRate(m, 48000);
  const t0 = performance.now();
  const a = renderNote(m, rate);
  slowest = Math.max(slowest, performance.now() - t0);
  let peak = 0;
  for (const v of a) {
    assert.ok(Number.isFinite(v), `note ${m}: not finite`);
    peak = Math.max(peak, Math.abs(v));
  }
  assert.ok(peak < 2, `note ${m}: peak ${peak}`);
  const start = rms(a, rate, 0, 0.5);
  assert.ok(start > 0.1 && start < 0.35, `note ${m}: level ${start}`);
  assert.ok(Math.abs(a[a.length - 1]) < 1e-3, `note ${m}: buffer ends abruptly`);
  decay[m] = db(rms(a, rate, 0.1, 0.3)) - db(rms(a, rate, 1.3, 1.5));
}
// higher strings lose their energy faster
assert.ok(decay[21] < decay[60] && decay[60] < decay[93], `decay ordering ${JSON.stringify(decay)}`);
// middle C: roughly 8-16 dB in the first second or so, as measured on grands
assert.ok(decay[60] > 8 && decay[60] < 20, `middle C decay ${decay[60]}`);

// stretched tuning: bass flat, middle exact, treble sharp
assert.ok(stretchCents(21) < -15 && stretchCents(60) === 0 && stretchCents(108) > 10);
assert.ok(Math.abs(frequency(69) - 440) < 1e-9);
// dampers stop bass notes more slowly than treble notes
assert.ok(dampTau(30) > dampTau(80));
// renders stay quick enough to do on demand
assert.ok(slowest < 400, `slowest render ${slowest.toFixed(0)} ms`);
console.log(`piano tests passed (slowest render ${slowest.toFixed(0)} ms)`);

// every key on the piano has a recording at most a semitone away, and the file is there
{
  const { existsSync } = await import('node:fs');
  const { sampleFor, sampleFile } = await import('../js/audio.js');
  for (let m = 21; m <= 108; m++) {
    const k = sampleFor(m);
    assert.ok(Math.abs(m - k) <= 1, `key ${m} is ${m - k} semitones from its recording`);
    assert.ok(existsSync(new URL(`../samples/piano/${sampleFile(k)}`, import.meta.url)), `missing ${sampleFile(k)}`);
  }
  console.log('piano recordings cover all 88 keys');
}
