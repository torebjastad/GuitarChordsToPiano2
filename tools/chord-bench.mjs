// Chord listening benchmark on real piano recordings.
//
//   node tools/chord-bench.mjs --data <folder with Decent Sampler pianos> [options]
//
// It plays practice sessions the way Legato would see them: chords voiced by
// Legato's own voicing engine, struck on a sampled piano with uneven finger
// velocities and timing, the previous chord still ringing (detached, legato,
// late pedal or fully blurred), through a phone-like microphone (high-pass,
// low-pass, room noise, a small room) at a random level. Before some chords a
// wrong chord with the same root is played first (D instead of Dsus4 and the
// like), which must not count. The detector is driven exactly as the app does:
// the target moves on when it reports a match.
//
// Options
//   --data DIR         pianos (default: ../GuitarTuner/TestData)
//   --pianos a,b       only pianos whose folder name contains one of these
//   --runs N           progressions per piano (default 6)
//   --set k=v,k=v      detector options (see DEFAULTS in js/chord-detect.js)
//   --sweep k=v1|v2    run once per value and compare
//   --clean            no microphone colouring, noise or room
//   --verbose          print every miss and false accept
//   --take a.wav,b.wav replay takes saved in Legato ("Show what it hears" -> Save):
//                      the same targets at the same moments, with --set options
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ChordListener, Band, profile, targetFor, fft, DEFAULTS, NAMES } from '../js/chord-detect.js';
import { parseChord } from '../js/music.js';
import { solve } from '../js/voicing.js';

const here = dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
const DATA = args.data || join(here, '..', '..', 'GuitarTuner', 'TestData');
const RATE = 48000;
const RUNS = +(args.runs || 6);

function parseArgs(a) {
  const o = {};
  for (let i = 0; i < a.length; i++) {
    if (!a[i].startsWith('--')) continue;
    const k = a[i].slice(2);
    o[k] = a[i + 1] && !a[i + 1].startsWith('--') ? a[++i] : true;
  }
  return o;
}
const parseSet = (s) =>
  Object.fromEntries(
    (s || '')
      .split(',')
      .filter(Boolean)
      .map((kv) => {
        const [k, v] = kv.split('=');
        return [k, v.includes('/') ? v.split('/').map(Number) : isNaN(+v) ? v : +v];
      }),
  );

// ------------------------------------------------------------------ random

let seed = 12345;
const rnd = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};
const pick = (a) => a[Math.floor(rnd() * a.length)];
const range = (a, b) => a + (b - a) * rnd();

// ------------------------------------------------------------------ WAV

/** A take saved by Legato: the audio, and the log the worker kept (targets, matches, onsets). */
function readTake(file) {
  const buf = readFileSync(file);
  const w = readWav(file);
  let meta = null;
  for (let p = 12; p + 8 <= buf.length; ) {
    const id = buf.toString('ascii', p, p + 4);
    const size = buf.readUInt32LE(p + 4);
    if (id === 'lgto') meta = JSON.parse(buf.toString('utf8', p + 8, p + 8 + size));
    p += 8 + size + (size & 1);
  }
  return { ...w, meta };
}

function replay(file, opts) {
  const { rate, data, meta } = readTake(file);
  if (!meta) return console.log(`${file}: no Legato log in this file`);
  const start = meta.start || 0;
  const events = meta.log.map((e) => ({ ...e, at: Math.round((e.t - start) * rate) })).filter((e) => e.at >= 0);
  const got = [];
  const L = new ChordListener(rate, {
    onMatch: (m) => got.push(`match ${m.id} at ${(m.at + start).toFixed(2)}s after ${Math.round(m.latency * 1000)} ms`),
    onHeard: (h) => got.push(`heard ${h.name} at ${((L.pos / rate) + start).toFixed(2)}s (missing ${h.missing.map((p) => NAMES[p])}, extra ${h.extra.map((p) => NAMES[p])})`),
  }, { cents: meta.cents || 0, ...opts });
  let k = 0;
  for (let i = 0; i < data.length; i += 128) {
    while (k < events.length && events[k].at <= i) {
      const e = events[k++];
      if (e.ev === 'target' && e.target) L.setTarget(e.target);
    }
    L.push(data.subarray(i, Math.min(data.length, i + 128)));
  }
  const was = meta.log.filter((e) => e.ev === 'match').map((e) => `match ${e.id} at ${e.t.toFixed(2)}s after ${e.ms} ms`);
  console.log(`${basename(file)}: ${((data.length / rate)).toFixed(1)} s, tuning ${(meta.cents || 0).toFixed(0)} cents`);
  console.log(`  in the app: ${was.join('; ') || 'no matches'}`);
  console.log(`  now:        ${got.join('; ') || 'nothing'}`);
}

function readWav(file) {
  const buf = readFileSync(file);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let p = 12;
  let fmt = null;
  let data = null;
  while (p + 8 <= buf.length) {
    const id = buf.toString('ascii', p, p + 4);
    const size = buf.readUInt32LE(p + 4);
    const body = p + 8;
    if (id === 'fmt ') {
      let format = buf.readUInt16LE(body);
      if (format === 0xfffe) format = buf.readUInt16LE(body + 24);
      fmt = { format, channels: buf.readUInt16LE(body + 2), rate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
    } else if (id === 'data') data = { start: body, size: Math.min(size, buf.length - body) };
    p = body + size + (size & 1);
  }
  if (!fmt || !data) return null;
  const { channels, bits, format } = fmt;
  const bytes = bits / 8;
  const frames = Math.floor(data.size / (bytes * channels));
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let s = 0;
    for (let c = 0; c < channels; c++) {
      const at = data.start + (i * channels + c) * bytes;
      let v;
      if (format === 3) v = bits === 32 ? buf.readFloatLE(at) : buf.readDoubleLE(at);
      else if (bits === 16) v = buf.readInt16LE(at) / 32768;
      else if (bits === 24) v = buf.readIntLE(at, 3) / 8388608;
      else if (bits === 32) v = buf.readInt32LE(at) / 2147483648;
      else v = (buf.readUInt8(at) - 128) / 128;
      s += v;
    }
    out[i] = s / channels;
  }
  return { rate: fmt.rate, data: out };
}

// ------------------------------------------------------------------ pianos

const attrs = (tag) => Object.fromEntries([...tag.matchAll(/(\w+)\s*=\s*"([^"]*)"/g)].map((m) => [m[1], m[2]]));
const SKIP_GROUP = /pad|texture|tape|systems|release|\brt\b|noise|ambient|hammer|key ?press|press ?key|mech|thump|sympath|resonance|pedal (up|down)/i;
// sample sets whose presets don't say which key a recording is (Mum's Upright maps F6 to MIDI 113)
const MISLABELLED = /mum's upright/i;

function findPresets(dir) {
  const out = [];
  const walk = (d, depth) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      const st = statSync(p);
      if (st.isDirectory() && depth < 3 && !/extra/i.test(f)) walk(p, depth + 1);
      else if (f.endsWith('.dspreset')) out.push(p);
    }
  };
  walk(dir, 0);
  return out;
}

/** The samples of one preset: per recorded key, the take closest to a firm mezzo-forte. */
function loadPreset(file) {
  const xml = readFileSync(file, 'utf8');
  const root = dirname(file);
  const byKey = new Map();
  let group = {};
  for (const m of xml.matchAll(/<(group|sample)\b([^>]*)>/g)) {
    const a = attrs(m[2]);
    if (m[1] === 'group') {
      group = a;
      continue;
    }
    if (group.trigger === 'release' || SKIP_GROUP.test(group.name || '') || SKIP_GROUP.test(group.tags || '')) continue;
    if (/onLoCC64|loCC64/.test(Object.keys(group).join()) && +(group.onLoCC64 ?? group.loCC64 ?? 0) > 0) continue; // pedal-down layers
    const s = { ...group, ...a };
    if (!s.path || s.trigger === 'release' || SKIP_GROUP.test(s.path)) continue;
    const key = +s.rootNote;
    if (!Number.isFinite(key)) continue;
    const lo = +(s.loVel ?? 1);
    const hi = +(s.hiVel ?? 127);
    const vel = 95;
    const fit = vel >= lo && vel <= hi ? 0 : Math.min(Math.abs(vel - lo), Math.abs(vel - hi));
    const rr = +(s.seqPosition ?? 1);
    const score = fit * 10 + (rr - 1) + (/rr[2-9]|_[2-9]\.wav$/i.test(s.path) ? 1 : 0);
    const prev = byKey.get(key);
    if (!prev || score < prev.score)
      byKey.set(key, { key, score, path: join(root, s.path.replace(/\\/g, '/')), start: +(s.start || 0), tuning: +(s.tuning || 0) });
  }
  return [...byKey.values()].sort((a, b) => a.key - b.key);
}

const decoded = new Map();
function sampleData(s) {
  let d = decoded.get(s.path);
  if (d === undefined) {
    try {
      const w = existsSync(s.path) ? readWav(s.path) : null;
      if (w) {
        // start 3 ms before the strike (some recordings lead in with silence or room)
        const x = w.data.subarray(s.start);
        let pk = 0;
        for (let i = 0; i < Math.min(x.length, w.rate); i++) pk = Math.max(pk, Math.abs(x[i]));
        let at = 0;
        while (at < x.length && Math.abs(x[at]) < pk * 0.05) at++;
        d = { rate: w.rate, data: x.subarray(Math.max(0, at - Math.round(0.003 * w.rate))) };
      } else d = null;
    } catch {
      d = null;
    }
    decoded.set(s.path, d);
  }
  return d;
}

/** Note `midi` at RATE, `secs` long, from the nearest recording, repitched like a sampler does. */
function noteFrom(piano, midi, secs) {
  let best = null;
  for (const s of piano.samples) if (!best || Math.abs(s.key - midi) < Math.abs(best.key - midi)) best = s;
  const d = sampleData(best);
  if (!d) return null;
  const step = 2 ** ((midi - best.key) / 12 + (best.tuning || 0) / 12) * (d.rate / RATE);
  const n = Math.round(secs * RATE);
  const out = new Float32Array(n);
  const x = d.data;
  for (let i = 0; i < n; i++) {
    const p = i * step;
    const k = Math.floor(p);
    if (k + 2 >= x.length) break;
    const f = p - k;
    const xm = k > 0 ? x[k - 1] : x[k];
    const a = x[k];
    const b = x[k + 1];
    const c = x[k + 2];
    out[i] = a + 0.5 * f * (b - xm + f * (2 * xm - 5 * a + 4 * b - c + f * (3 * (a - b) + c - xm)));
  }
  return out;
}

// ------------------------------------------------------------------ the room and the microphone

function biquad(x, type, f, q = 0.707) {
  const w = (2 * Math.PI * f) / RATE;
  const al = Math.sin(w) / (2 * q);
  const c = Math.cos(w);
  let b0, b1, b2;
  if (type === 'hp') [b0, b1, b2] = [(1 + c) / 2, -(1 + c), (1 + c) / 2];
  else [b0, b1, b2] = [(1 - c) / 2, 1 - c, (1 - c) / 2];
  const a0 = 1 + al;
  const a1 = -2 * c;
  const a2 = 1 - al;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const y = (b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1;
    x1 = x[i];
    y2 = y1;
    y1 = y;
    x[i] = y;
  }
}

/** A small Schroeder room. */
function room(x, wet) {
  const combs = [1557, 1617, 1491, 1422].map((d) => ({ d: Math.round((d * RATE) / 44100), buf: null, i: 0, g: 0.77 }));
  const aps = [225, 556].map((d) => ({ d: Math.round((d * RATE) / 44100), buf: null, i: 0 }));
  for (const c of [...combs, ...aps]) c.buf = new Float32Array(c.d);
  for (let n = 0; n < x.length; n++) {
    const inp = x[n];
    let s = 0;
    for (const c of combs) {
      const y = c.buf[c.i];
      c.buf[c.i] = inp + y * c.g;
      c.i = (c.i + 1) % c.d;
      s += y;
    }
    s /= 4;
    for (const a of aps) {
      const y = a.buf[a.i];
      const v = s + y * 0.5;
      a.buf[a.i] = v;
      a.i = (a.i + 1) % a.d;
      s = y - 0.5 * v;
    }
    x[n] = inp + wet * s;
  }
}

function pinkNoise(n, level) {
  const out = new Float32Array(n);
  let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < n; i++) {
    const w = rnd() * 2 - 1;
    b0 = 0.99765 * b0 + w * 0.099046;
    b1 = 0.963 * b1 + w * 0.2965164;
    b2 = 0.57 * b2 + w * 1.0526913;
    out[i] = (b0 + b1 + b2 + w * 0.1848) * level * 0.25;
  }
  return out;
}

// ------------------------------------------------------------------ sessions

const PROGRESSIONS = [
  ['D', 'Dsus4', 'D', 'Dsus2', 'D', 'G', 'A', 'Asus4', 'A'],
  ['C', 'G', 'Am', 'F', 'C', 'G/B', 'Am7', 'Fmaj7'],
  ['G', 'Gsus4', 'G', 'Em', 'C', 'Cadd9', 'D', 'Dsus4', 'D'],
  ['Am', 'F', 'C', 'G', 'Am', 'Dm7', 'E7', 'Am'],
  ['E', 'Esus4', 'E', 'A', 'Asus2', 'A', 'B7', 'E'],
  ['F', 'C/E', 'Dm', 'Bb', 'F/A', 'Gm7', 'C7', 'F'],
  ['Bm', 'G', 'D', 'A', 'Bm', 'Em7', 'A7', 'D'],
  ['C', 'Cmaj7', 'C7', 'F', 'Fm', 'C', 'G7', 'C'],
  ['Eb', 'Ab', 'Bb', 'Cm', 'Ab', 'Bb', 'Ebsus4', 'Eb'],
  ['D', 'Dmaj7', 'D7', 'G', 'Gm', 'D', 'A', 'D'],
];
// played instead of the chord, to check it does not count: same root, a near-miss quality
const NEAR = {
  '': ['sus4', 'sus2', 'm', 'maj7', '7'],
  m: ['', 'sus2', 'sus4', 'm7'],
  sus4: ['', 'sus2', 'm'],
  sus2: ['', 'sus4', 'm'],
  7: ['', 'maj7', 'sus4'],
  maj7: ['', '7', '6'],
  m7: ['m', '7', 'm6'],
  add9: ['', 'sus2'],
};

function transposeName(name, semis) {
  const c = parseChord(name);
  const root = (c.root + semis + 12) % 12;
  const flat = ['Db', 'Eb', 'Gb', 'Ab', 'Bb'];
  const nm = (pc) => (NAMES[pc].includes('#') && rnd() < 0.5 ? flat[[1, 3, 6, 8, 10].indexOf(pc)] : NAMES[pc]);
  return nm(root) + c.quality + (c.bass != null ? '/' + nm((c.bass + semis + 12) % 12) : '');
}

function voiced(names) {
  const events = names.map((name, i) => ({ i, name, orig: name, chord: parseChord(name) }));
  const sol = solve(events, {}).result;
  return events.map((e, i) => ({ ...e, notes: [...sol[i].lh, ...sol[i].rh], lh: sol[i].lh, rh: sol[i].rh }));
}

/** One practice session on one piano: what is struck, when, and what the detector reports. */
function session(piano, progression, opts, mic) {
  const semis = Math.floor(rnd() * 12) - 5;
  const names = progression.map((n) => transposeName(n, semis));
  const chords = voiced(names);
  const style = pick(['detached', 'legato', 'pedal', 'blur']);
  const plays = []; // { k, wrong, t, notes, name }
  let t = 0.6;
  for (let k = 0; k < chords.length; k++) {
    const c = chords[k];
    const q = c.chord.quality.replace(/\/.*/, '');
    if (k > 0 && NEAR[q] && rnd() < 0.45) {
      const wrongName = NAMES[c.chord.root] + pick(NEAR[q]);
      const w = voiced([...names.slice(0, k), wrongName])[k];
      plays.push({ k, wrong: true, t, notes: w.notes, name: wrongName });
      t += range(0.7, 1.1);
    }
    plays.push({ k, wrong: false, t, notes: c.notes, name: c.name });
    t += range(0.55, 1.5);
  }
  const total = t + 1.2;
  const n = Math.round(total * RATE);
  const mix = new Float32Array(n);
  const roll = rnd() < 0.2; // rolled chords: fingers 15-35 ms apart
  for (let p = 0; p < plays.length; p++) {
    const pl = plays[p];
    const next = plays[p + 1];
    let release =
      !next ? pl.t + 1.5
      : style === 'detached' ? next.t - range(0.08, 0.2)
      : style === 'legato' ? next.t + range(0.0, 0.05)
      : style === 'pedal' ? next.t + range(0.06, 0.15)
      : next.t + range(0.4, 0.9);
    const sorted = [...pl.notes].sort((a, b) => a - b);
    sorted.forEach((m, j) => {
      const dt = roll ? j * range(0.015, 0.035) : range(0, 0.018);
      const start = pl.t + dt;
      const secs = Math.max(0.2, release - start) + 0.6;
      const x = noteFrom(piano, m, secs);
      if (!x) return;
      const gain = (j === sorted.length - 1 ? 1 : range(0.45, 0.95)) * (m < 55 ? range(0.8, 1.1) : 1);
      const at = Math.round(start * RATE);
      const relAt = Math.round((release - start) * RATE);
      const tau = 0.06 * RATE;
      for (let i = 0; i < x.length && at + i < n; i++) {
        const env = i < relAt || m >= 89 ? 1 : Math.exp(-(i - relAt) / tau);
        mix[at + i] += x[i] * gain * env * piano.gain;
      }
    });
    pl.onset = pl.t;
  }
  if (mic) {
    biquad(mix, 'hp', range(120, 220));
    biquad(mix, 'lp', range(6000, 9000));
    room(mix, range(0.15, 0.4));
    let pk = 0;
    for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(mix[i]));
    const noise = pinkNoise(n, pk * 10 ** (-range(32, 48) / 20));
    for (let i = 0; i < n; i++) mix[i] += noise[i];
  }
  const level = 10 ** (-range(0, 24) / 20); // distance and microphone gain
  for (let i = 0; i < n; i++) mix[i] *= level;

  // drive it the way the app does
  const targetOf = (k) => {
    const prev = k > 0 ? targetFor(chords[k - 1].chord, chords[k - 1].notes) : null;
    return targetFor(chords[k].chord, chords[k].notes, prev && { ...prev, name: chords[k - 1].name });
  };
  const matches = [];
  const onsets = [];
  let cur = 0;
  const listener = new ChordListener(
    RATE,
    {
      onOnset: (e) => onsets.push(e.t),
      onMatch: (m) => {
        matches.push({ ...m, k: cur });
        cur++;
        if (cur < chords.length) listener.setTarget({ id: cur, ...targetOf(cur) });
      },
    },
    opts,
  );
  listener.setTarget({ id: 0, ...targetOf(0) });
  // a missed chord: the player taps Next just before playing the next one
  const taps = plays.filter((p) => p.k > 0).map((p) => ({ k: p.k, t: p.t - 0.12 }));
  const chunk = 128;
  for (let i = 0; i < n; i += chunk) {
    const time = i / RATE;
    while (taps.length && taps[0].t <= time) {
      const tap = taps.shift();
      if (cur < tap.k) {
        cur = tap.k;
        listener.setTarget({ id: cur, ...targetOf(cur) });
      } else if (cur > tap.k) {
        // a wrong chord was taken for this one: go back, as the player would
        cur = tap.k;
        listener.setTarget({ id: cur, ...targetOf(cur) });
      }
    }
    listener.push(mix.subarray(i, Math.min(n, i + chunk)));
  }

  // score
  const res = { hits: 0, plays: 0, wrongs: 0, falseAccepts: 0, early: 0, lat: [], misses: [], fas: [], ms: listener.stats.ms, audio: total };
  for (let p = 0; p < plays.length; p++) {
    const pl = plays[p];
    const end = plays[p + 1] ? plays[p + 1].t : total;
    const during = matches.filter((m) => m.at >= pl.t && m.at < end + 0.0001);
    if (pl.wrong) {
      res.wrongs++;
      if (during.length) {
        res.falseAccepts++;
        const m = during[0];
        res.fas.push(`${pl.name} [${pl.notes.join(' ')}] taken for ${chords[pl.k].name} [${chords[pl.k].notes.join(' ')}] after ${((m.at - pl.t) * 1000).toFixed(0)} ms, ${(m.window * 1000).toFixed(0)} ms window (${style}${roll ? ', rolled' : ''}, prev ${pl.k > 0 ? chords[pl.k - 1].name : '-'})`);
      }
    } else {
      res.plays++;
      const hit = during.find((m) => m.id === pl.k);
      if (hit) {
        res.hits++;
        res.lat.push(hit.at - pl.t);
      } else res.misses.push(`${pl.name} [${pl.notes.join(' ')}] (${style}${roll ? ', rolled' : ''})`);
    }
  }
  // matches that came with no chord being played for them (ringing taken for a new strike)
  for (const m of matches) {
    const pl = [...plays].reverse().find((p) => p.t <= m.at);
    if (!pl || m.at - pl.t > 1.0) res.early++;
  }
  // onsets: each strike found within 60 ms (rolled chords: of their first note), and how many extra
  res.strikes = plays.length;
  res.found = plays.filter((p) => onsets.some((t) => t >= p.t - 0.03 && t <= p.t + 0.06)).length;
  res.onsetErr = plays.map((p) => onsets.find((t) => t >= p.t - 0.03 && t <= p.t + 0.06)).filter((t) => t != null).map((t, i) => t);
  res.extraOnsets = onsets.filter((t) => !plays.some((p) => t >= p.t - 0.03 && t <= p.t + 0.25)).length;
  return res;
}

// ------------------------------------------------------------------ run

function pianos() {
  const want = args.pianos ? String(args.pianos).toLowerCase().split(',') : null;
  const out = [];
  for (const file of findPresets(DATA)) {
    const name = basename(file, '.dspreset');
    if (/softer|no release|pad/i.test(name) || MISLABELLED.test(name)) continue;
    if (want && !want.some((w) => file.toLowerCase().includes(w))) continue;
    const samples = loadPreset(file).filter((s) => /\.wav$/i.test(s.path) && existsSync(s.path));
    if (samples.length < 8) continue;
    const piano = { name, samples, gain: 1 };
    // level: a middle C struck at the chosen layer peaks at 0.3
    const c4 = noteFrom(piano, 60, 0.5);
    if (!c4) continue;
    let pk = 0;
    for (const v of c4) pk = Math.max(pk, Math.abs(v));
    if (pk < 1e-4) continue;
    piano.gain = 0.3 / pk;
    out.push(piano);
  }
  return out;
}

const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) + '%' : '-');
const q = (a, p) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};

function bench(opts, label, list) {
  seed = 12345;
  const total = { hits: 0, plays: 0, wrongs: 0, falseAccepts: 0, early: 0, lat: [], ms: 0, audio: 0, strikes: 0, found: 0, extraOnsets: 0 };
  const rows = [];
  for (const piano of list) {
    const r = { hits: 0, plays: 0, wrongs: 0, falseAccepts: 0, early: 0, lat: [], ms: 0, audio: 0, strikes: 0, found: 0, extraOnsets: 0 };
    for (let i = 0; i < RUNS; i++) {
      const s = session(piano, PROGRESSIONS[(i + rows.length) % PROGRESSIONS.length], opts, !args.clean);
      for (const k of ['hits', 'plays', 'wrongs', 'falseAccepts', 'early', 'ms', 'audio', 'strikes', 'found', 'extraOnsets']) r[k] += s[k];
      r.lat.push(...s.lat);
      if (args.verbose) {
        for (const m of s.misses) console.log(`  miss  ${piano.name}: ${m}`);
        for (const f of s.fas) console.log(`  FALSE ${piano.name}: ${f}`);
      }
    }
    rows.push([piano.name.slice(0, 26).padEnd(26), pct(r.hits, r.plays).padStart(7), pct(r.falseAccepts, r.wrongs).padStart(7), String(r.early).padStart(5), (q(r.lat, 0.5) * 1000).toFixed(0).padStart(6), (q(r.lat, 0.9) * 1000).toFixed(0).padStart(6)]);
    for (const k of ['hits', 'plays', 'wrongs', 'falseAccepts', 'early', 'ms', 'audio', 'strikes', 'found', 'extraOnsets']) total[k] += r[k];
    total.lat.push(...r.lat);
  }
  if (!args.sweep) {
    console.log('piano                         hits  wrong✓ ghost   p50ms  p90ms');
    for (const row of rows) console.log(row.join(' '));
  }
  console.log(
    `${label.padEnd(30)} hits ${pct(total.hits, total.plays)} (${total.plays})  wrong chords accepted ${pct(total.falseAccepts, total.wrongs)} (${total.wrongs})  ghosts ${total.early}  latency p50 ${(q(total.lat, 0.5) * 1000).toFixed(0)} ms p90 ${(q(total.lat, 0.9) * 1000).toFixed(0)} ms  cpu ${((100 * total.ms) / 1000 / total.audio).toFixed(2)}%  onsets found ${pct(total.found, total.strikes)} extra ${total.extraOnsets}`,
  );
}

/** Single notes: is the strongest activation the note that was struck (or its octave)? Checks the sample mapping and the templates. */
function noteCheck(piano, opts) {
  const o = { ...DEFAULTS, ...opts };
  const L = 2 ** Math.round(Math.log2(RATE * o.window));
  const band = new Band(RATE, L, o);
  const rows = [];
  let ok = 0;
  let n = 0;
  for (let m = 33; m <= 96; m += 1) {
    const x = noteFrom(piano, m, 0.3);
    if (!x) continue;
    const off = Math.round(0.01 * RATE);
    const v = band.spectrum(x, off);
    const h = band.decompose(v, o);
    let j = 0;
    for (let i = 1; i < h.length; i++) if (h[i] > h[j]) j = i;
    const got = o.noteLo + j;
    const s = profile(h, o.noteLo, o, band.nNotes).s;
    const others = s.map((v, pc) => (pc === m % 12 ? 0 : v));
    const worst = Math.max(...others);
    n++;
    const good = got % 12 === m % 12 && worst < o.off;
    if (good) ok++;
    else rows.push(`${m}->${got}${got % 12 === m % 12 ? '' : '!'} (${NAMES[others.indexOf(worst)]} ${worst.toFixed(2)})`);
  }
  console.log(`${piano.name.padEnd(26)} ${ok}/${n}  ${rows.join('  ')}`);
}

/**
 * Partial amplitudes of real pianos: for recorded keys only (no repitching),
 * the level of partials 1..12 relative to the strongest, in the first 85 ms
 * after the strike. Prints the median over pianos per register, in dB.
 */
function partials(list) {
  const P = 12;
  const groups = [33, 40, 47, 54, 61, 68, 75, 82, 89];
  const acc = groups.map(() => Array.from({ length: P }, () => []));
  const N = 4096;
  const pad = 8;
  const re = new Float64Array(N * pad);
  const im = new Float64Array(N * pad);
  for (const piano of list) {
    for (const s of piano.samples) {
      if (s.key < 30 || s.key > 92) continue;
      const d = sampleData(s);
      if (!d || d.rate !== 48000 && d.rate !== 44100) continue;
      const x = d.data;
      // find the strike
      let pk = 0;
      for (let i = 0; i < Math.min(x.length, d.rate); i++) pk = Math.max(pk, Math.abs(x[i]));
      let at = 0;
      while (at < x.length && Math.abs(x[at]) < pk * 0.05) at++;
      at += Math.round(0.01 * d.rate);
      if (at + N >= x.length) continue;
      re.fill(0);
      im.fill(0);
      for (let i = 0; i < N; i++) re[i] = x[at + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / N));
      fft(re, im);
      const binHz = d.rate / (N * pad);
      const f0 = 440 * 2 ** ((s.key - 69) / 12);
      const amps = [];
      for (let p = 1; p <= P; p++) {
        const B = 3e-4 * 2 ** ((s.key - 60) / 12);
        const f = p * f0 * Math.sqrt(1 + Math.min(B, 3e-3) * p * p);
        if (f > 0.45 * d.rate) break;
        const a = Math.floor((f * 2 ** (-60 / 1200)) / binHz);
        const z = Math.ceil((f * 2 ** (60 / 1200)) / binHz);
        let m = 0;
        for (let k = a; k <= z; k++) m = Math.max(m, Math.hypot(re[k], im[k]));
        amps.push(m);
      }
      const top = Math.max(...amps);
      if (!(top > 0)) continue;
      const g = groups.reduce((bi, gm, i) => (Math.abs(gm - s.key) < Math.abs(groups[bi] - s.key) ? i : bi), 0);
      amps.forEach((a, p) => acc[g][p].push(20 * Math.log10(a / top + 1e-6)));
    }
  }
  console.log('register  ' + Array.from({ length: P }, (_, p) => ('p' + (p + 1)).padStart(5)).join(''));
  const table = [];
  groups.forEach((gm, i) => {
    const row = acc[i].map((v) => (v.length ? q(v, 0.5) : NaN));
    table.push([gm, row.map((v) => (Number.isFinite(v) ? Math.round(v) : null))]);
    console.log(String(gm).padEnd(10) + row.map((v) => (Number.isFinite(v) ? v.toFixed(0) : '-').padStart(5)).join('') + `   (${acc[i][0].length} keys)`);
  });
  console.log(JSON.stringify(table));
}

/** How far each piano is from A440: median offset of mid-register fundamentals, in cents. */
function tuningOf(piano) {
  const N = 8192;
  const pad = 4;
  const re = new Float64Array(N * pad);
  const im = new Float64Array(N * pad);
  const offs = [];
  for (const s of piano.samples) {
    if (s.key < 55 || s.key > 84) continue;
    const d = sampleData(s);
    if (!d || d.data.length < N + 4800) continue;
    re.fill(0);
    im.fill(0);
    const at = Math.round(0.05 * d.rate);
    for (let i = 0; i < N; i++) re[i] = d.data[at + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / N));
    fft(re, im);
    const binHz = d.rate / (N * pad);
    const f = 440 * 2 ** ((s.key - 69) / 12 + (s.tuning || 0) / 12);
    const a = Math.floor((f * 2 ** (-0.6 / 12)) / binHz);
    const z = Math.ceil((f * 2 ** (0.6 / 12)) / binHz);
    let k = a;
    for (let i = a; i <= z; i++) if (Math.hypot(re[i], im[i]) > Math.hypot(re[k], im[k])) k = i;
    const m0 = Math.hypot(re[k - 1], im[k - 1]);
    const m1 = Math.hypot(re[k], im[k]);
    const m2 = Math.hypot(re[k + 1], im[k + 1]);
    const p = (0.5 * (m0 - m2)) / (m0 - 2 * m1 + m2 || 1);
    offs.push(1200 * Math.log2(((k + p) * binHz) / f));
  }
  return offs.length ? q(offs, 0.5) : NaN;
}

/**
 * Chords struck one after another (--trace "F,Fsus4": F, then Fsus4 a second
 * later with F released as it lands) and what each analysis window of the
 * last one makes of it, listening for --target (default: the last chord).
 */
function trace(piano, spec, opts) {
  const o = { ...DEFAULTS, ...opts };
  const names = spec.split(',');
  const cs = voiced(names);
  const c = cs[cs.length - 1];
  const tc = args.target ? voiced([...names.slice(0, -1), String(args.target)])[names.length - 1] : c;
  const n = Math.round((0.3 + names.length) * RATE);
  const mix = new Float32Array(n);
  cs.forEach((ch, k) => {
    const at = Math.round((0.3 + k) * RATE);
    const rel = k < cs.length - 1 ? Math.round((1 + +(args.hold || 0.03)) * RATE) : n;
    [...ch.notes].sort((a, b) => a - b).forEach((m, j) => {
      const x = noteFrom(piano, m, 1.8);
      const d = Math.round(j * +(args.roll || 0) * RATE / 1000);
      for (let i = 0; i < x.length && at + d + i < n; i++) mix[at + d + i] += x[i] * piano.gain * 0.7 * (i + d < rel ? 1 : Math.exp(-(i + d - rel) / (0.06 * RATE)));
    });
  });
  const L = new ChordListener(RATE, { onMatch: (m) => console.log(`  match after ${(m.latency * 1000).toFixed(0)} ms`) }, o);
  const target = targetFor(tc.chord, tc.notes);
  const t1 = Math.round((0.3 + names.length - 1 - 0.1) * RATE);
  const orig = L.evaluate.bind(L);
  L.evaluate = (ep, k, post, now) => {
    if (now < t1) return;
    orig(ep, k, post, now);
    const r = ep.last;
    const hmax = Math.max(...r.h);
    const top = [...r.h].map((v, j) => [o.noteLo + j, v / hmax]).filter((e) => e[1] > 0.05).sort((a, b) => b[1] - a[1]).slice(0, 8);
    console.log(
      `  +${(((now - ep.t0) / RATE) * 1000).toFixed(0).padStart(4)}ms L${L.bands[k].len} ` +
        'up ' + [...r.p.up].map((v, pc) => (v >= 0.1 ? NAMES[pc] + ':' + v.toFixed(2) : '')).filter(Boolean).join(' ') +
        ' low ' + [...r.p.low].map((v, pc) => (v >= 0.1 ? NAMES[pc] + ':' + v.toFixed(2) : '')).filter(Boolean).join(' ') +
        `  | ${top.map(([m, v]) => m + ':' + v.toFixed(2)).join(' ')}  ${r.verdict.ok ? 'OK' : 'miss ' + r.verdict.missing.map((p) => NAMES[p]) + ' extra ' + r.verdict.extra.map((p) => NAMES[p])}`,
    );
  };
  console.log(`${piano.name}: ${spec} [${c.notes.join(' ')}] listening for ${tc.name} [${tc.notes.join(' ')}] req ${target.req.map((p) => NAMES[p])} allow ${target.allow.map((p) => NAMES[p])}`);
  for (let i = 0; i < n; i += 128) {
    if (i <= t1 && i + 128 > t1) L.setTarget({ id: 0, ...target });
    L.push(mix.subarray(i, i + 128));
  }
}

if (args.take) {
  for (const f of String(args.take).split(',')) replay(f, parseSet(args.set));
  process.exit(0);
}

const list = pianos();
if (!list.length) {
  console.log(`No pianos found under ${DATA}. Point --data at a folder of Decent Sampler pianos.`);
  process.exit(1);
}
console.log(`${list.length} pianos: ${list.map((p) => p.name).join(', ')}`);
const base = parseSet(args.set);
if (args.tuning) {
  for (const p of list) console.log(p.name.padEnd(26), tuningOf(p).toFixed(1), 'cents');
} else if (args.partials) {
  partials(list);
} else if (args.notes) {
  for (const p of list) noteCheck(p, base);
} else if (args.trace) {
  for (const p of list) trace(p, String(args.trace), base);
} else if (args.sweep) {
  const [k, vals] = String(args.sweep).split('=');
  for (const v of vals.split('|')) {
    let val = v.includes('/') ? v.split('/').map(Number) : isNaN(+v) ? v : +v;
    if (Array.isArray(DEFAULTS[k]) && !Array.isArray(val)) val = [val];
    bench({ ...base, [k]: val }, `${k}=${v}`, list);
  }
} else bench(base, 'all', list);
