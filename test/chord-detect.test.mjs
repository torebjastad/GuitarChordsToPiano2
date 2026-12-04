// Chord listening (js/chord-detect.js), on chords rendered by Legato's own
// physical piano model, so it runs without recordings. The benchmark on real
// sampled pianos is tools/chord-bench.mjs.
import assert from 'node:assert/strict';
import { ChordListener, targetFor, NAMES, STRICTNESS } from '../js/chord-detect.js';
import { parseChord } from '../js/music.js';
import { solve } from '../js/voicing.js';
import { renderNote } from '../js/piano.js';

const RATE = 48000;
const notes = new Map();
const note = (m) => {
  if (!notes.has(m)) notes.set(m, renderNote(m, RATE, { vel: 0.7, seconds: 2.2 }));
  return notes.get(m);
};

const voiced = (names) => {
  const events = names.map((name, i) => ({ i, name, orig: name, chord: parseChord(name) }));
  const sol = solve(events, {}).result;
  return events.map((e, i) => ({ ...e, notes: [...sol[i].lh, ...sol[i].rh] }));
};

let seed = 7;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

/**
 * Strike `first`, then `second` 1.1 s later (the first released `hold` s after
 * that), listening for `target` once the first has been heard. Returns the
 * matches reported after the second strike.
 */
function play(first, second, target, { hold = 0.03, level = 0.4, opts = {} } = {}) {
  const [a, b] = voiced([first, second]);
  const tb = voiced([first, target])[1]; // what the app shows (and listens for)
  const n = Math.round(2.6 * RATE);
  const x = new Float32Array(n);
  const strike = (ch, at, rel) => {
    ch.notes.forEach((m, j) => {
      const y = note(m);
      const s = Math.round((at + rnd() * 0.012) * RATE);
      const r = Math.round(rel * RATE) - s;
      const g = level * (0.6 + 0.4 * rnd());
      for (let i = 0; i < y.length && s + i < n; i++) x[s + i] += y[i] * g * (i < r ? 1 : Math.exp(-(i - r) / (0.06 * RATE)));
    });
  };
  strike(a, 0.3, 1.4 + hold);
  strike(b, 1.4, 9);
  for (let i = 0; i < n; i++) x[i] += (rnd() * 2 - 1) * 1e-4; // a quiet room
  const matches = [];
  const ear = new ChordListener(RATE, { onMatch: (m) => matches.push(m) }, opts);
  if (process.env.DEBUG === '2') {
    const orig = ear.evaluate.bind(ear);
    ear.evaluate = (ep, k, post, now) => {
      orig(ep, k, post, now);
      const v = ep.last.verdict;
      const hm = Math.max(...ep.last.h);
      const top = [...ep.last.h].map((v, j) => [ear.o.noteLo + j, v / hm]).filter((e) => e[1] > 0.08).sort((a, b) => b[1] - a[1]).slice(0, 7).map(([m, v]) => m + ':' + v.toFixed(2)).join(' ');
      if (v) console.log(`  t0=${(ep.t0 / RATE).toFixed(3)} +${Math.round(((now - ep.t0) / RATE) * 1000)}ms L${ear.bands[k].len} ${v.ok ? 'OK' : 'no'}${v.stale ? ' stale' : ''} heard ${v.heard} miss ${v.missing.map((p) => NAMES[p])} extra ${v.extra.map((p) => NAMES[p])} fit ${v.fit?.toFixed(3)} rival ${v.rival?.toFixed(3)} | ${top}`);
    };
  }
  const prev = targetFor(a.chord, a.notes);
  for (let i = 0; i < n; i += 128) {
    if (i <= 1.2 * RATE && i + 128 > 1.2 * RATE) ear.setTarget({ id: 1, ...targetFor(tb.chord, tb.notes, { ...prev, name: first }) });
    ear.push(x.subarray(i, i + 128));
  }
  if (process.env.DEBUG) console.log(first, '>', second, `[${b.notes}]`, 'for', target, `[${tb.notes}]`, matches.map((m) => Math.round(m.latency * 1000) + 'ms'));
  return matches;
}

// what to listen for
{
  const t = targetFor(parseChord('Dsus4'), [38, 50, 62, 67, 69]);
  assert.deepEqual(t.req, [2, 7], 'Dsus4 needs D and G');
  assert.deepEqual(t.allow, [2, 7, 9], 'Dsus4 may have A');
  const names = t.rivals.map((r) => r.name);
  for (const r of ['D', 'Dsus2', 'Dm', 'D5']) assert.ok(names.includes(r), `Dsus4 is compared with ${r}`);
  const c7 = targetFor(parseChord('C7'), [36, 48, 60, 64, 67]); // Simple mode: the 7th left out
  assert.ok(!c7.req.includes(10), 'a 7th the voicing leaves out is not required');
  assert.ok(c7.allow.includes(10), '... but still allowed');
  const slash = targetFor(parseChord('C/G'), [43, 55, 60, 64, 67]);
  assert.ok(slash.allow.includes(7), 'the bass of a slash chord is allowed');
}

// D, Dsus2 and Dsus4: only the chord that was played counts
const family = ['D', 'Dsus2', 'Dsus4'];
const lat = [];
for (const played of family) {
  for (const target of family) {
    const m = play('A', played, target);
    if (played === target) {
      assert.ok(m.length === 1, `${played} heard when listening for ${target}`);
      lat.push(m[0].latency);
    } else assert.equal(m.length, 0, `${played} must not count as ${target}`);
  }
}

// other near misses: the 3rd, the 7th
for (const [played, target] of [
  ['Am', 'A'],
  ['A', 'Am'],
  ['Cmaj7', 'C7'],
  ['C', 'C7'],
  ['G', 'Gsus4'],
]) {
  assert.equal(play('F', played, target).length, 0, `${played} must not count as ${target}`);
}
for (const [prev, chord] of [
  ['C', 'G/B'],
  ['G', 'Em'],
  ['F', 'C'],
  ['E7', 'Am'],
]) {
  const m = play(prev, chord, chord);
  assert.ok(m.length === 1, `${chord} after ${prev}`);
  lat.push(m[0].latency);
}
// F/A doubles the A (A2, A3): on this model piano A3's 3rd partial (E5) is loud enough to
// look like Fmaj7. Normal misses it; Forgiving gives overtones of the shown keys the benefit
// of the doubt, without letting the near misses above through.
assert.equal(play('Bb', 'F/A', 'F/A', { opts: STRICTNESS.forgiving }).length, 1, 'F/A after Bb (forgiving)');
for (const [played, target] of [
  ['D', 'Dsus4'],
  ['Dsus4', 'D'],
  ['Am', 'A'],
  ['Cmaj7', 'C7'],
]) {
  assert.equal(play('A', played, target, { opts: STRICTNESS.forgiving }).length, 0, `${played} must not count as ${target} (forgiving)`);
}
assert.equal(play('D', 'D', 'Dsus4', { hold: 0.9, opts: STRICTNESS.forgiving }).length, 0, 'D again must not count as Dsus4 (forgiving)');

// the chord before, struck again, is not the next one (D's 5th partial is an F#, but no G)
assert.equal(play('D', 'D', 'Dsus4').length, 0, 'D again must not count as Dsus4');
assert.equal(play('D', 'D', 'Dsus4', { hold: 0.9 }).length, 0, 'D again, pedal down, must not count as Dsus4');
assert.equal(play('Dsus4', 'Dsus4', 'D', { hold: 0.9 }).length, 0, 'Dsus4 again must not count as D');

// the previous chord still sounding under the pedal, and a chord played again
assert.equal(play('D', 'Dsus4', 'Dsus4', { hold: 0.5 }).length, 1, 'Dsus4 heard over D still ringing');
assert.equal(play('G', 'G', 'G', { hold: 0.1 }).length, 1, 'the same chord struck again counts');

// ringing alone is not a strike
{
  const [a] = voiced(['G']);
  const n = Math.round(2.5 * RATE);
  const x = new Float32Array(n);
  for (const m of a.notes) {
    const y = note(m);
    const s = Math.round(0.3 * RATE);
    for (let i = 0; i < y.length && s + i < n; i++) x[s + i] += y[i] * 0.4;
  }
  const matches = [];
  const ear = new ChordListener(RATE, { onMatch: (m) => matches.push(m) });
  for (let i = 0; i < n; i += 128) {
    if (i <= 0.9 * RATE && i + 128 > 0.9 * RATE) ear.setTarget({ id: 2, ...targetFor(a.chord, a.notes) });
    ear.push(x.subarray(i, i + 128));
  }
  assert.equal(matches.length, 0, 'a chord already ringing when the target is set does not count');
}

// any level from a whisper to loud
for (const level of [0.02, 0.9]) assert.equal(play('A', 'D', 'D', { level }).length, 1, `heard at level ${level}`);

lat.sort((a, b) => a - b);
const median = lat[lat.length >> 1];
assert.ok(median < 0.15, `median latency ${Math.round(median * 1000)} ms`);

// the worker's saved take is a valid WAV with the log inside
{
  const posted = [];
  globalThis.self = { postMessage: (m) => posted.push(m) };
  await import('../js/listen-worker.js');
  const port = { onmessage: null };
  self.onmessage({ data: { type: 'init', rate: RATE, port, recordSeconds: 2 } });
  self.onmessage({ data: { type: 'target', target: { id: 0, name: 'D', ...targetFor(parseChord('D'), [38, 50, 62, 66, 69]) } } });
  const [d] = voiced(['D']);
  const x = new Float32Array(RATE);
  for (const m of d.notes) {
    const y = note(m);
    for (let i = 0; i < x.length - 4800; i++) x[4800 + i] += y[i] * 0.3;
  }
  for (let i = 0; i < x.length; i += 512) port.onmessage({ data: x.slice(i, i + 512) });
  assert.ok(posted.some((m) => m.type === 'match' && m.id === 0), 'the worker reports the match');
  self.onmessage({ data: { type: 'dump' } });
  const wav = posted.find((m) => m.type === 'dump').wav;
  const v = new DataView(wav);
  const tag = (o) => String.fromCharCode(...new Uint8Array(wav, o, 4));
  assert.equal(tag(0), 'RIFF');
  assert.equal(tag(8), 'WAVE');
  assert.equal(v.getUint32(24, true), RATE);
  const dataLen = v.getUint32(40, true);
  assert.equal(dataLen, RATE * 2, 'one second of 16-bit audio');
  assert.equal(tag(44 + dataLen), 'lgto');
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(wav, 44 + dataLen + 8, v.getUint32(44 + dataLen + 4, true))));
  assert.ok(meta.log.some((e) => e.ev === 'match'), 'the log has the match');
  delete globalThis.self;
}

console.log(`chord listening tests passed (median latency ${Math.round(median * 1000)} ms, ${NAMES.length} pitch classes)`);
