// Hearing which chord is played on a piano, fast enough to turn the page as
// the chord lands. Pure DSP (no DOM, no Web Audio), so it runs in a worker
// and in Node tests alike. docs/chord-listening.md has the background.
//
// The app always knows which chord should come next, so the job is to check
// that chord rather than recognise any chord:
//
// 1. Onsets: log spectral flux with a max filter (after Böck & Widmer's
//    SuperFlux), measured against a tracked noise floor, every ~5 ms.
// 2. On each onset, the spectrum just before it is kept: whatever was already
//    ringing (the previous chord, the pedal, the room) is subtracted later, so
//    only sound that is new counts.
// 3. Windows starting at the onset are analysed as soon as each fits (about
//    43, 64 and 85 ms), then a sliding 85 ms window for the rest of the episode.
// 4. Each spectrum is decomposed onto harmonic piano-note templates (partials
//    stretched by string inharmonicity, shaped like the analysis window) with
//    non-negative multiplicative updates under the beta-divergence (Dessein,
//    Cont & Lemaitre 2010; the same idea as Mauch's NNLS chroma). Every partial
//    is credited to the note that made it, so D's 5th partial (an F#) counts
//    as D and not as a third: that is what tells D from Dsus4.
// 5. Note activations fold into 12 pitch classes. A chord matches when every
//    essential tone is there and no foreign pitch class is.

const TAU = 2 * Math.PI;
const pow2 = (x) => 2 ** Math.round(Math.log2(x));
export const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export const DEFAULTS = {
  // analysis
  window: 0.085, // longest window, seconds (rounded to a power of two samples)
  steps: [0.5, 0.75, 1], // windows tried after an onset, as fractions of the longest
  pad: 2, // zero padding factor
  hop: 0.0107, // analysis tick, seconds
  guardPre: 0.008, // the "before" spectrum ends this long before the onset
  guardPost: 0.002, // windows after the onset start this much later
  episode: 0.4, // seconds after an onset during which it may still be matched (90% match within 150 ms; looking longer only adds chances to be fooled)
  maxEpisodes: 3,
  ring: true, // explain what rang before the strike with a template of it (else subtract it)
  ringMax: 1, // ... which may stay at most this loud
  subtract: 1, // share of the "before" spectrum taken away, when ring is off
  // note templates
  noteLo: 31, // G1
  noteHi: 100, // E7
  binsPerSemi: 3,
  fMax: 6000,
  decay: 'measured', // partial levels: 'measured' (PARTIAL_DB) or a number d for p^-d ...
  hp: 60, // ... times a high-pass for phone microphones (Hz)
  partials: 16,
  tol: 20, // cents either side a partial may stray (tuning, inharmonicity) and still fit
  // decomposition
  beta: 1,
  iters: 40,
  sparsity: 0,
  floor: 1e-3, // spectrum values this far below the peak count as nothing
  prune: 0.25, // drop a note when neither its fundamental nor its octave is there to this share of what it predicts
  refit: 15, // iterations after pruning
  noise: true, // smooth templates that take what isn't a note
  // decision
  split: 52, // E3: the left hand plays below, the chord's colour is above
  pcPow: 0.5, // pitch-class salience = activation^pcPow, relative to the strongest in its register
  quiet: 0.03, // a register this much quieter than the other counts as silent
  on: 0.2, // an essential tone must reach this
  off: 0.3, // a foreign pitch class above the split must stay below this
  offLow: 0.8, // ... and below it (low strings smear into their neighbours)
  compare: true, // decide by model comparison (else by thresholds on the profile)
  pre: 0.12, // an essential tone must at least reach this in the free fit before models are compared
  lambda: 0.02, // what each pitch class a model uses costs, as a share of the spectrum
  margin: 0.006, // how much better than every rival the target must fit
  marginShort: 0.01, // ... plus this much more for each extra window-length of shortening (43 ms: +1x)
  overtone: 0, // benefit of the doubt when a rival's extra notes all sit on overtones of the shown keys ("forgiving": 0.03) ...
  overtoneReq: 0.4, // ... and every essential tone reaches this in the free fit
  fitIters: 15,
  fresh: 0.3, // share of the sound the target's notes must explain (the rest: ringing from before, noise)
  confirm: 1, // consecutive matching windows needed
  cents: 0, // the piano's tuning against A440, to start from
  autoTune: true, // follow the piano's tuning as it plays
  // onsets
  onsetFrame: 0.021,
  onsetDelta: 0.09, // flux above the recent average needed for an onset
  onsetGap: 0.03, // seconds between onsets
  onsetLag: 2, // compare with the frame this many hops back (1 or 2)
  onsetHold: 0.25, // for this long after an onset ...
  onsetHoldGain: 2.5, // ... a new one needs this many times the rise
  onsetMax: 0, // max filter across this many neighbouring bins (SuperFlux uses 1)
  onsetLevel: 2.5, // the frame must be this many times the noise floor
};

/**
 * How sure it must be. Forgiving lets a near-miss through more often (a bright
 * piano's overtones can look like an extra note); Strict misses more chords
 * played right. Measured on 13 sampled pianos (tools/chord-bench.mjs):
 * normal catches about 94% of chords played right and takes about 6% of
 * near-misses (Dmaj7 for D and the like) for the chord.
 */
export const STRICTNESS = {
  forgiving: { margin: 0.004, overtone: 0.03 },
  normal: { margin: 0.006, overtone: 0 },
  strict: { margin: 0.012, overtone: 0 },
};

// ------------------------------------------------------------------ FFT

const fftCache = new Map();
function fftTables(n) {
  let t = fftCache.get(n);
  if (t) return t;
  const rev = new Uint32Array(n);
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    rev[i] = j;
  }
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((TAU * i) / n);
    sin[i] = -Math.sin((TAU * i) / n);
  }
  t = { rev, cos, sin };
  fftCache.set(n, t);
  return t;
}

/** In-place complex FFT (radix 2). */
export function fft(re, im) {
  const n = re.length;
  const { rev, cos, sin } = fftTables(n);
  for (let i = 1; i < n; i++) {
    const j = rev[i];
    if (i < j) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let i = 0; i < n; i += size) {
      for (let j = 0, k = 0; j < half; j++, k += step) {
        const a = i + j;
        const b = a + half;
        const tr = re[b] * cos[k] - im[b] * sin[k];
        const ti = re[b] * sin[k] + im[b] * cos[k];
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
}

function hann(n) {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((TAU * (i + 0.5)) / n);
  return w;
}

/** Magnitude of a Hann window's transform, x window-bins from its centre, relative to the peak. */
function hannKernel(x) {
  x = Math.abs(x);
  if (x < 1e-6) return 1;
  if (Math.abs(x - 1) < 1e-6) return 0.5;
  if (x >= 2) return 0; // sidelobes (-31 dB and below) are left out
  return Math.abs(Math.sin(Math.PI * x) / (Math.PI * x) / (1 - x * x));
}

// ------------------------------------------------------------------ piano physics

// inharmonicity coefficient B by key (the same curve as the piano model in piano.js)
const INHARMONICITY = [
  [21, 3.2e-4],
  [33, 1.6e-4],
  [45, 1.1e-4],
  [52, 1.6e-4],
  [60, 3.0e-4],
  [72, 7.5e-4],
  [84, 1.9e-3],
  [96, 5.0e-3],
  [108, 1.4e-2],
];
function inharmonicity(k) {
  const T = INHARMONICITY;
  if (k <= T[0][0]) return T[0][1];
  for (let i = 1; i < T.length; i++) {
    if (k <= T[i][0]) {
      const u = (k - T[i - 1][0]) / (T[i][0] - T[i - 1][0]);
      return Math.exp(Math.log(T[i - 1][1]) + u * (Math.log(T[i][1]) - Math.log(T[i - 1][1])));
    }
  }
  return T[T.length - 1][1];
}
// How loud partials 1-12 are relative to the strongest, in dB, in the first 85 ms
// after the strike: the median over 14 sampled pianos (grands and uprights) by
// register, measured with tools/chord-bench.mjs --partials. Bass strings have a
// weak fundamental and strong 2nd-7th partials; treble notes are nearly pure.
const PARTIAL_DB = [
  [33, [-31, -4, -1, -5, -9, -12, -16, -25, -28, -20, -18, -20]],
  [40, [-13, 0, -6, -10, -11, -16, -19, -29, -29, -24, -29, -29]],
  [47, [-4, -1, -7, -16, -17, -20, -24, -32, -38, -37, -36, -42]],
  [54, [0, 0, -16, -24, -26, -28, -32, -45, -53, -53, -58, -62]],
  [61, [0, -7, -13, -22, -32, -35, -38, -51, -67, -66, -67, -66]],
  [68, [0, -9, -22, -33, -45, -45, -61, -59, -72, -74, -74, -72]],
  [75, [0, -16, -31, -40, -47, -54, -61, -65, -73, -80, -78, -83]],
  [82, [0, -22, -39, -47, -57, -63, -67, -72, -77, -79, -81, -86]],
  [89, [0, -27, -40, -55, -70, -78, -81, -84, -84, -87, -87, -88]],
];
/** Amplitude of partial p (1-based) of key m, from the measured table (linear between registers). */
function partialAmp(m, p) {
  const T = PARTIAL_DB;
  const row = (i) => {
    const r = T[i][1];
    return p <= r.length ? r[p - 1] : r[r.length - 1] - 3 * (p - r.length);
  };
  let db;
  if (m <= T[0][0]) db = row(0);
  else if (m >= T[T.length - 1][0]) db = row(T.length - 1);
  else {
    let i = 1;
    while (T[i][0] < m) i++;
    const u = (m - T[i - 1][0]) / (T[i][0] - T[i - 1][0]);
    db = row(i - 1) * (1 - u) + row(i) * u;
  }
  return 10 ** (db / 20);
}

/** Pianos are tuned stretched: bass a little flat, treble a little sharp (Railsback). */
function stretchCents(m) {
  if (m < 52) return -0.0265 * (52 - m) ** 2;
  if (m > 69) return 0.0125 * (m - 69) ** 2;
  return 0;
}
export const midiHz = (m, a4 = 440) => a4 * 2 ** ((m - 69) / 12);

// ------------------------------------------------------------------ analysis at one window length

/**
 * One analysis resolution: a window of `len` samples, its log-frequency bins
 * (binsPerSemi per semitone from just below noteLo) and the note templates
 * as they look through this window.
 */
export class Band {
  constructor(rate, len, o, a4 = 440) {
    this.rate = rate;
    this.len = len;
    this.n = 2 ** Math.ceil(Math.log2(len * o.pad));
    this.win = hann(len);
    this.re = new Float64Array(this.n);
    this.im = new Float64Array(this.n);
    this.mag = new Float64Array(this.n / 2 + 1);
    this.scale = 4 / len; // a sinusoid of amplitude A peaks at about A
    const bps = o.binsPerSemi;
    this.bps = bps;
    const lo = o.noteLo - 1; // one semitone of room below the lowest note
    const top = Math.min(o.fMax, 0.45 * rate);
    const nb = Math.floor((12 * Math.log2(top / midiHz(lo, a4)) + 0.5) * bps);
    this.nb = nb;
    this.fc = new Float64Array(nb);
    this.k0 = new Int32Array(nb);
    this.k1 = new Int32Array(nb); // -1: interpolate between k0 and k0+1
    this.frac = new Float64Array(nb);
    this.hw = new Float64Array(nb);
    const binHz = rate / this.n;
    const half = 2 ** (1 / (24 * bps)) - 1;
    for (let b = 0; b < nb; b++) {
      const f = midiHz(lo + b / bps, a4);
      this.fc[b] = f;
      const hw = f * half;
      const a = Math.ceil((f - hw) / binHz);
      const z = Math.floor((f + hw) / binHz);
      if (z - a >= 1) {
        // several FFT bins fall in this log bin: take the largest
        this.k0[b] = a;
        this.k1[b] = z;
        this.hw[b] = hw;
      } else {
        // fewer: read the spectrum at the bin's centre
        const x = f / binHz;
        this.k0[b] = Math.floor(x);
        this.k1[b] = -1;
        this.frac[b] = x - Math.floor(x);
        this.hw[b] = 0;
      }
    }
    this.buildNotes(o, a4);
  }

  buildNotes(o, a4) {
    const { nb, fc, hw, len, rate } = this;
    const notes = [];
    const lo = fc[0];
    const binOf = (f) => Math.round(this.bps * 12 * Math.log2(f / lo));
    const slack = 2 ** (o.tol / 1200) - 1;
    for (let m = o.noteLo; m <= o.noteHi; m++) {
      const f0 = midiHz(m, a4) * 2 ** (stretchCents(m) / 1200);
      const B = inharmonicity(m);
      const col = new Float64Array(nb);
      const fps = [];
      for (let p = 1; p <= o.partials; p++) {
        const fp = p * f0 * Math.sqrt(1 + B * p * p);
        if (fp > fc[nb - 1]) break;
        fps.push(fp);
        const shape = o.decay === 'measured' ? partialAmp(m, p) : p ** -o.decay;
        const amp = shape / (1 + (o.hp / fp) ** 2);
        const reach = (2.2 * rate) / len + fp * slack;
        for (let b = 0; b < nb; b++) {
          const d = Math.abs(fc[b] - fp);
          if (d > reach + hw[b]) continue;
          const x = (Math.max(0, d - hw[b] - fp * slack) * len) / rate;
          const v = amp * hannKernel(x);
          if (v > col[b]) col[b] = v; // partials of one note seldom overlap; where they do, the louder one shows
        }
      }
      let sum = 0;
      for (let b = 0; b < nb; b++) sum += col[b];
      const idx = [];
      const val = [];
      for (let b = 0; b < nb; b++) {
        if (col[b] > 1e-3 * sum) {
          idx.push(b);
          val.push(col[b] / sum);
        }
      }
      // where its fundamental and octave sit, and how loud the template has them, for pruning
      const anchors = fps.slice(0, 2).map((f) => {
        const b = Math.max(0, Math.min(nb - 1, binOf(f)));
        return { b, w: col[b] / sum };
      });
      notes.push({ midi: m, idx: Int32Array.from(idx), val: Float64Array.from(val), anchors });
    }
    this.nNotes = notes.length;
    // smooth, overlapping bumps half an octave apart: they soak up what isn't a note
    // (the hammer's knock, rumble, breath noise) so it isn't pinned on some low note's
    // dense comb of partials. They can't fit a sharp peak as well as a note can.
    if (o.noise) {
      const oct = Math.log2(fc[nb - 1] / fc[0]);
      for (let c = 0.25; c < oct; c += 0.5) {
        const idx = [];
        const val = [];
        let sum = 0;
        for (let b = 0; b < nb; b++) {
          const d = Math.abs(Math.log2(fc[b] / fc[0]) - c);
          if (d < 0.75) {
            const v = 0.5 + 0.5 * Math.cos((Math.PI * d) / 0.75);
            idx.push(b);
            val.push(v);
            sum += v;
          }
        }
        notes.push({ midi: null, idx: Int32Array.from(idx), val: Float64Array.from(val.map((v) => v / sum)), anchors: [] });
      }
    }
    this.notes = notes;
    this.wh = new Float64Array(nb);
    this.ra = new Float64Array(nb);
    this.rb = new Float64Array(nb);
  }

  /**
   * Strong spectral peaks between fLo and fHi in the last spectrum() call,
   * with parabolic interpolation: [[Hz, magnitude], ...].
   */
  peaks(fLo, fHi, rel = 0.05, max = 24) {
    const { mag, rate, n } = this;
    const binHz = rate / n;
    const a = Math.max(2, Math.floor(fLo / binHz));
    const z = Math.min(mag.length - 3, Math.ceil(fHi / binHz));
    let top = 0;
    for (let k = a; k <= z; k++) if (mag[k] > top) top = mag[k];
    const out = [];
    // a true peak, not a ripple: the largest within +-2 bins
    for (let k = a; k <= z; k++) {
      const m = mag[k];
      if (m < rel * top || m < mag[k - 1] || m < mag[k + 1] || m < mag[k - 2] || m < mag[k + 2]) continue;
      const p = (0.5 * (mag[k - 1] - mag[k + 1])) / (mag[k - 1] - 2 * m + mag[k + 1] || 1);
      out.push([(k + p) * binHz, m]);
    }
    out.sort((x, y) => y[1] - x[1]);
    return out.slice(0, max);
  }

  /** Log-frequency magnitude spectrum of `len` samples of `x` from `start`. */
  spectrum(x, start, out = new Float64Array(this.nb)) {
    const { re, im, win, len, n, mag } = this;
    for (let i = 0; i < len; i++) re[i] = x[start + i] * win[i];
    re.fill(0, len);
    im.fill(0);
    fft(re, im);
    const kTop = n / 2;
    for (let k = 0; k <= kTop; k++) mag[k] = Math.hypot(re[k], im[k]) * this.scale;
    for (let b = 0; b < this.nb; b++) {
      const k0 = this.k0[b];
      const k1 = this.k1[b];
      if (k1 < 0) {
        const f = this.frac[b];
        out[b] = mag[k0] * (1 - f) + mag[Math.min(k0 + 1, kTop)] * f;
      } else {
        let m = 0;
        for (let k = k0; k <= k1 && k <= kTop; k++) if (mag[k] > m) m = mag[k];
        out[b] = m;
      }
    }
    return out;
  }

  /**
   * Non-negative decomposition of spectrum v onto the note templates:
   * multiplicative updates minimising the beta-divergence. h is used as the
   * starting point when given (warm start) and returned.
   */
  decompose(v, o, h = null) {
    const { notes, nb, wh, ra, rb } = this;
    const nn = notes.length;
    let vmax = 0;
    let vsum = 0;
    for (let b = 0; b < nb; b++) {
      vsum += v[b];
      if (v[b] > vmax) vmax = v[b];
    }
    if (!h) {
      h = new Float64Array(nn + 1); // the last one: how much of the ringing from before is still there
      // start from each template's correlation with the spectrum
      for (let j = 0; j < nn; j++) {
        const { idx, val } = notes[j];
        let s = 0;
        for (let t = 0; t < idx.length; t++) s += val[t] * v[idx[t]];
        h[j] = s + 1e-12;
      }
      let hs = 0;
      for (let j = 0; j < nn; j++) hs += h[j];
      const k = vsum / (hs || 1);
      for (let j = 0; j < nn; j++) h[j] *= k;
      h[nn] = this.ring ? 0.5 * this.ringCap : 0;
    } else {
      // warm start: notes pruned last time get a small chance again (updates can't revive a zero)
      let hs = 0;
      for (let j = 0; j < nn; j++) hs += h[j];
      const seed = (1e-3 * (hs || vsum)) / nn + 1e-12;
      for (let j = 0; j < nn; j++) if (h[j] < seed) h[j] = seed;
      h[nn] = this.ring ? Math.max(h[nn], 0.05 * this.ringCap) : 0;
    }
    if (vmax <= 0) {
      h.fill(0);
      return h;
    }
    this.iterate(v, h, o, o.iters, vmax, vsum);
    if (o.prune > 0) {
      // a note whose fundamental and octave are both missing is a ghost: some other
      // note's partials explained by a lower one (F1's 5th partial standing in for A3)
      let pruned = false;
      const W = this.wh; // still holds the model from the last iteration
      for (let j = 0; j < this.nNotes; j++) {
        const hj = h[j];
        if (hj === 0) continue;
        let support = 0;
        for (const { b, w } of notes[j].anchors) {
          const want = hj * w;
          if (want <= 0) continue;
          let got = v[b];
          if (b > 0 && v[b - 1] > got) got = v[b - 1];
          if (b < nb - 1 && v[b + 1] > got) got = v[b + 1];
          // the note's share of what is there, when others predict energy here too
          const share = Math.min(got, (got * want) / Math.max(W[b], want));
          const s = share / want;
          if (s > support) support = s;
        }
        if (support < o.prune) {
          h[j] = 0;
          pruned = true;
        }
      }
      if (pruned && o.refit > 0) this.iterate(v, h, o, o.refit, vmax, vsum);
    }
    return h;
  }

  /**
   * Refit v using only notes whose pitch class is in `mask` (12 bits), starting
   * from `from` (the free fit), and return the KL divergence left over: how
   * much of the spectrum that set of pitch classes can't explain.
   */
  fit(v, mask, o, from, out) {
    const { notes, nb, wh } = this;
    const nn = notes.length;
    let vmax = 0;
    let vsum = 0;
    for (let b = 0; b < nb; b++) {
      vsum += v[b];
      if (v[b] > vmax) vmax = v[b];
    }
    let hs = 0;
    for (let j = 0; j < nn; j++) hs += from[j];
    const seed = (1e-3 * (hs || vsum)) / nn + 1e-12;
    for (let j = 0; j < nn; j++) {
      const m = notes[j].midi;
      out[j] = m === null || mask & (1 << m % 12) ? Math.max(from[j], seed) : 0;
    }
    out[nn] = this.ring ? Math.max(from[nn], 0.05 * this.ringCap) : 0;
    this.iterate(v, out, o, o.fitIters, vmax, vsum);
    return this.divergence(v, out, vmax * o.floor);
  }

  /**
   * What was ringing before the strike, as one more template: whatever of it is
   * still sounding can be explained by it, at most at its old level (strings
   * only fade), so only new sound needs notes. null: none.
   */
  setRing(pre, o) {
    let R = 0;
    if (pre) for (let b = 0; b < this.nb; b++) R += pre[b];
    if (!(R > 0)) {
      this.ring = null;
      this.ringCap = 0;
      return;
    }
    const ring = (this.ringBuf ||= new Float64Array(this.nb));
    for (let b = 0; b < this.nb; b++) ring[b] = pre[b] / R;
    this.ring = ring;
    this.ringCap = R * o.ringMax;
  }

  /** KL divergence between v and the model W h. */
  divergence(v, h, eps) {
    const { notes, nb, wh } = this;
    wh.fill(eps);
    for (let j = 0; j < notes.length; j++) {
      const hj = h[j];
      if (hj === 0) continue;
      const { idx, val } = notes[j];
      for (let t = 0; t < idx.length; t++) wh[idx[t]] += hj * val[t];
    }
    const hr = this.ring ? h[notes.length] : 0;
    if (hr > 0) for (let b = 0; b < nb; b++) wh[b] += hr * this.ring[b];
    let d = 0;
    for (let b = 0; b < nb; b++) {
      const x = v[b];
      const y = wh[b];
      d += x > 0 ? x * Math.log(x / y) - x + y : y;
    }
    return d;
  }

  iterate(v, h, o, iters, vmax, vsum) {
    const { notes, nb, wh, ra, rb } = this;
    const nn = notes.length;
    const eps = vmax * o.floor;
    const beta = o.beta;
    const lam = o.sparsity * (vsum / nb);
    for (let it = 0; it < iters; it++) {
      wh.fill(eps);
      for (let j = 0; j < nn; j++) {
        const hj = h[j];
        if (hj === 0) continue;
        const { idx, val } = notes[j];
        for (let t = 0; t < idx.length; t++) wh[idx[t]] += hj * val[t];
      }
      const ring = this.ring;
      const hr = ring ? h[nn] : 0;
      if (hr > 0) for (let b = 0; b < nb; b++) wh[b] += hr * ring[b];
      if (beta === 1) {
        for (let b = 0; b < nb; b++) ra[b] = v[b] / wh[b];
      } else if (beta === 0.5) {
        for (let b = 0; b < nb; b++) {
          const r = 1 / Math.sqrt(wh[b]);
          rb[b] = r;
          ra[b] = (v[b] * r) / wh[b];
        }
      } else {
        for (let b = 0; b < nb; b++) {
          const p = wh[b] ** (beta - 1);
          rb[b] = p;
          ra[b] = (v[b] * p) / wh[b];
        }
      }
      for (let j = 0; j < nn; j++) {
        if (h[j] === 0) continue;
        const { idx, val } = notes[j];
        let num = 0;
        let den = lam;
        if (beta === 1) {
          for (let t = 0; t < idx.length; t++) num += val[t] * ra[idx[t]];
          den += 1; // templates sum to 1
        } else {
          for (let t = 0; t < idx.length; t++) {
            num += val[t] * ra[idx[t]];
            den += val[t] * rb[idx[t]];
          }
        }
        h[j] *= num / (den || 1);
      }
      if (hr > 0) {
        let num = 0;
        let den = 0;
        for (let b = 0; b < nb; b++) {
          num += ring[b] * ra[b];
          den += beta === 1 ? ring[b] : ring[b] * rb[b];
        }
        h[nn] = Math.min(this.ringCap, hr * (num / (den || 1)));
      }
    }
    return h;
  }
}

// ------------------------------------------------------------------ pitch classes and chords

/**
 * Pitch-class salience from note activations, per register: below `split`
 * (the left hand's root, octave and fifth, and where low strings smear) and
 * above it (where a chord's 3rd, 4th, 2nd and 7th live). Each register is
 * measured against its own strongest note, so a loud bass can't drown the
 * right hand. s is the two combined, for display.
 */
export function profile(h, noteLo, o, nNotes = h.length) {
  let maxUp = 0;
  let maxLow = 0;
  for (let j = 0; j < nNotes; j++) {
    if (noteLo + j >= o.split) maxUp = Math.max(maxUp, h[j]);
    else maxLow = Math.max(maxLow, h[j]);
  }
  const all = Math.max(maxUp, maxLow);
  const up = new Float64Array(12);
  const low = new Float64Array(12);
  // a register with next to nothing in it is left empty, not blown up to full scale
  const useUp = maxUp > 0 && maxUp >= o.quiet * all;
  const useLow = maxLow > 0 && maxLow >= o.quiet * all;
  for (let j = 0; j < nNotes; j++) {
    const m = noteLo + j;
    const pc = m % 12;
    if (m >= o.split) {
      if (!useUp) continue;
      const v = (h[j] / maxUp) ** o.pcPow;
      if (v > up[pc]) up[pc] = v;
    } else {
      if (!useLow) continue;
      const v = (h[j] / maxLow) ** o.pcPow;
      if (v > low[pc]) low[pc] = v;
    }
  }
  const s = new Float64Array(12);
  for (let pc = 0; pc < 12; pc++) s[pc] = Math.max(up[pc], low[pc]);
  return { s, up, low };
}

const bitsOf = (pcs) => pcs.reduce((m, pc) => m | (1 << pc), 0);
const popcount = (m) => {
  let n = 0;
  for (; m; m &= m - 1) n++;
  return n;
};
const pcsOf = (mask) => NAMES.map((_, pc) => pc).filter((pc) => mask & (1 << pc));

/**
 * What to listen for. chord: { root, tones: [{ iv, opt }], bass } as parseChord
 * gives it; voicing: the MIDI notes the app shows; prev: the chord before it
 * (as a target), still ringing perhaps. Essential tones the voicing leaves out
 * (a 7th in Simple mode) are not required; anything in the chord or the
 * voicing is allowed.
 *
 * rivals are what the sound is compared with: the same root with every other
 * common quality (D against Dsus2, Dsus4, Dm, D7, D5 ...), the previous chord,
 * and anything at all.
 */
export function targetFor(chord, voicing = [], prev = null) {
  const allow = new Set();
  const req = new Set();
  for (const t of chord.tones) {
    const pc = (((chord.root + t.iv) % 12) + 12) % 12;
    allow.add(pc);
    if (!t.opt) req.add(pc);
  }
  if (chord.bass != null) allow.add(chord.bass);
  if (voicing.length) {
    const v = new Set(voicing.map((m) => ((m % 12) + 12) % 12));
    for (const pc of [...req]) if (!v.has(pc)) req.delete(pc);
    for (const pc of v) allow.add(pc);
  }
  const mask = bitsOf([...allow]);
  const extra = chord.bass != null ? 1 << chord.bass : 0;
  const rivals = [];
  const seen = new Set([mask]);
  const add = (name, m) => {
    if (seen.has(m)) return;
    seen.add(m);
    rivals.push({ name, mask: m });
  };
  for (const [q, ivs] of QUALITIES) add(NAMES[chord.root] + q, bitsOf(ivs.map((iv) => (chord.root + iv) % 12)) | extra);
  add(NAMES[chord.root], 1 << chord.root); // the root alone (octaves in the left hand)
  if (prev?.mask) add(prev.name || 'previous', prev.mask);
  return {
    req: [...req].sort((a, b) => a - b),
    allow: [...allow].sort((a, b) => a - b),
    mask,
    rivals,
    root: chord.root,
    notes: [...voicing],
  };
}

/** Does the profile match the target? Every essential tone in some register, nothing foreign in either. */
export function judge(p, target, o) {
  const missing = target.req.filter((pc) => p.s[pc] < o.on);
  const extra = [];
  for (let pc = 0; pc < 12; pc++) {
    if (!target.allow.includes(pc) && (p.up[pc] > o.off || p.low[pc] > o.offLow)) extra.push(pc);
  }
  return { ok: !missing.length && !extra.length, missing, extra };
}

const QUALITIES = [
  ['', [0, 4, 7]],
  ['m', [0, 3, 7]],
  ['sus2', [0, 2, 7]],
  ['sus4', [0, 5, 7]],
  ['5', [0, 7]],
  ['7', [0, 4, 7, 10]],
  ['maj7', [0, 4, 7, 11]],
  ['m7', [0, 3, 7, 10]],
  ['6', [0, 4, 7, 9]],
  ['m6', [0, 3, 7, 9]],
  ['add9', [0, 2, 4, 7]],
  ['madd9', [0, 2, 3, 7]],
  ['7sus4', [0, 5, 7, 10]],
  ['dim', [0, 3, 6]],
  ['m7b5', [0, 3, 6, 10]],
  ['dim7', [0, 3, 6, 9]],
  ['aug', [0, 4, 8]],
  ['mmaj7', [0, 3, 7, 11]],
  ['9', [0, 2, 4, 7, 10]],
];

/** A name for what was heard (for display): the chord whose tones best cover the pitch classes present. */
export function nameChord(s, o, bassPc = null) {
  const present = [];
  for (let pc = 0; pc < 12; pc++) if (s[pc] >= o.on) present.push(pc);
  if (!present.length) return null;
  if (present.length === 1) return NAMES[present[0]];
  let best = null;
  for (let r = 0; r < 12; r++) {
    for (const [q, ivs] of QUALITIES) {
      const pcs = ivs.map((iv) => (r + iv) % 12);
      let score = 0;
      for (const pc of present) score += pcs.includes(pc) ? s[pc] : -1.2 * s[pc];
      for (const iv of ivs) {
        const pc = (r + iv) % 12;
        if (!present.includes(pc)) score -= iv === 7 ? 0.1 : 0.7; // a missing 5th hardly matters
      }
      score -= ivs.length * 0.02; // the simpler name wins a tie
      if (r === bassPc) score += 0.15;
      if (!best || score > best.score) best = { score, name: NAMES[r] + q };
    }
  }
  return best.name;
}

// ------------------------------------------------------------------ onsets

export class Onsets {
  constructor(rate, o) {
    this.len = pow2(rate * o.onsetFrame);
    this.hop = this.len / 4;
    this.win = hann(this.len);
    this.re = new Float64Array(this.len);
    this.im = new Float64Array(this.len);
    const binHz = rate / this.len;
    this.kLo = Math.max(1, Math.round(40 / binHz));
    this.kHi = Math.min(this.len / 2 - 1, Math.round(6000 / binHz));
    const nk = this.kHi - this.kLo + 1;
    this.hist = [new Float64Array(nk), new Float64Array(nk), new Float64Array(nk)]; // last three frames
    this.flux = [];
    this.floor = 0;
    this.frames = 0;
    this.last = -Infinity;
    this.o = o;
    this.rate = rate;
  }

  /** Feed the frame of `len` samples starting at x[start] (absolute time `t`); returns true on an onset. */
  step(x, start, t) {
    const { re, im, win, len, kLo, kHi, o } = this;
    for (let i = 0; i < len; i++) re[i] = x[start + i] * win[i];
    im.fill(0);
    fft(re, im);
    const cur = this.hist[2];
    this.hist[2] = this.hist[1];
    this.hist[1] = this.hist[0];
    this.hist[0] = cur;
    let level = 0;
    for (let k = kLo; k <= kHi; k++) {
      const m = Math.hypot(re[k], im[k]) * (4 / len);
      cur[k - kLo] = m;
      level += m;
    }
    const nk = kHi - kLo + 1;
    level /= nk;
    // noise floor: falls at once, rises slowly (about 1 dB a second)
    this.frames++;
    if (this.frames === 1 || level < this.floor) this.floor = level;
    else this.floor *= 1 + 0.12 * (this.hop / this.rate);
    const eps = Math.max(this.floor, 1e-7);
    // flux against the frame `onsetLag` hops back (optionally through a max filter
    // across neighbouring bins, which hides vibrato but also a new note a
    // semitone from a ringing one, so it is off by default)
    const ref = this.hist[o.onsetLag];
    const w = o.onsetMax;
    let flux = 0;
    if (this.frames > 2) {
      for (let k = 0; k < nk; k++) {
        let m = ref[k];
        for (let d = 1; d <= w; d++) {
          if (k >= d && ref[k - d] > m) m = ref[k - d];
          if (k + d < nk && ref[k + d] > m) m = ref[k + d];
        }
        const d = Math.log((eps + cur[k]) / (eps + m));
        if (d > 0) flux += d;
      }
      flux /= nk;
    }
    const f = this.flux;
    let mean = 0;
    let max = 0;
    for (let i = 0; i < f.length; i++) {
      mean += f[i];
      if (i >= f.length - 3 && f[i] > max) max = f[i];
    }
    mean = f.length ? mean / f.length : 0;
    f.push(flux);
    if (f.length > 10) f.shift();
    this.lastFlux = flux;
    // just after a strike, the strings beat and the fingers trail: only a clearly
    // stronger rise counts as a new strike then
    const since = t - this.last;
    const delta = since < o.onsetHold * this.rate ? o.onsetDelta * o.onsetHoldGain : o.onsetDelta;
    const onset = flux >= max && flux > mean + delta && level > o.onsetLevel * eps && since > o.onsetGap * this.rate;
    if (onset) this.last = t;
    return onset;
  }
}

// ------------------------------------------------------------------ the listener

/**
 * Feed it microphone samples; it reports onsets, what it heard and when the
 * target chord was played. Time is counted in samples since the start.
 *
 *   const ear = new ChordListener(48000, { onMatch, onHeard });
 *   ear.setTarget({ id: 12, req: [2, 7], allow: [2, 7, 9] });
 *   ear.push(float32Chunk);
 */
export class ChordListener {
  constructor(rate, handlers = {}, opts = {}) {
    this.rate = rate;
    this.o = { ...DEFAULTS, ...opts };
    this.h = handlers;
    const o = this.o;
    this.cents = o.cents; // the piano's tuning, relative to A440
    this.tune = { re: 0, im: 0, w: 0 };
    this.build();
    const L = this.full.len;
    this.onsets = new Onsets(rate, o);
    this.size = 1 << Math.ceil(Math.log2(rate * 3)); // three seconds of history
    this.ring = new Float32Array(this.size);
    this.lin = new Float32Array(L + 8); // a window copied out of the ring
    this.pos = 0; // samples received
    this.nextOnset = this.onsets.len;
    this.hop = Math.max(this.onsets.hop, Math.round((rate * o.hop) / this.onsets.hop) * this.onsets.hop);
    this.nextTick = L;
    this.episodes = [];
    this.target = null;
    this.muteUntil = 0;
    this.post = this.bands.map((b) => new Float64Array(b.nb));
    this.slide = new Float64Array(this.full.nb);
    this.diff = this.bands.map((b) => new Float64Array(b.nb));
    this.stats = { onsets: 0, evals: 0, ms: 0 };
  }

  /** (Re)build the analysis bands for the current tuning. */
  build() {
    const o = this.o;
    const L = pow2(this.rate * o.window);
    const a4 = 440 * 2 ** (this.cents / 1200);
    this.bands = o.steps.map((f) => new Band(this.rate, Math.round(L * f), o, a4));
    this.full = this.bands[this.bands.length - 1];
    if (this.episodes) {
      // spectra kept from before the change were binned for the old tuning
      this.episodes = [];
      this.post = this.bands.map((b) => new Float64Array(b.nb));
      this.slide = new Float64Array(this.full.nb);
      this.diff = this.bands.map((b) => new Float64Array(b.nb));
    }
  }

  /**
   * Tuning: strong peaks of a fresh chord sit some cents off the equal-tempered
   * grid when the piano is not at A440. Their circular mean offset (a semitone
   * is a full turn) is accumulated over strikes; once it is clear, the note
   * templates move to it. Home pianos are often 10-50 cents flat.
   */
  observeTuning(band) {
    const o = this.o;
    if (!o.autoTune) return;
    const a4 = 440 * 2 ** (this.cents / 1200);
    const T = this.tune;
    for (const [f, m] of band.peaks(150, 1600)) {
      const semis = 12 * Math.log2(f / a4);
      const ang = 2 * Math.PI * (semis - Math.round(semis));
      const w = m * m;
      T.re += w * Math.cos(ang);
      T.im += w * Math.sin(ang);
      T.w += w;
    }
  }

  settleTuning() {
    const o = this.o;
    const T = this.tune;
    if (!o.autoTune || T.w <= 0) return;
    const R = Math.hypot(T.re, T.im) / T.w; // 1: every peak agrees
    const off = (Math.atan2(T.im, T.re) / (2 * Math.PI)) * 100;
    T.strikes = (T.strikes || 0) + 1;
    if (R > 0.6 && T.strikes >= 2 && Math.abs(off) > 3) {
      this.cents = Math.max(-60, Math.min(60, this.cents + off));
      this.build();
      this.h.onTuning?.(this.cents);
      T.re = T.im = T.w = 0;
      T.strikes = 0;
    } else {
      // older strikes count less
      T.re *= 0.7;
      T.im *= 0.7;
      T.w *= 0.7;
    }
  }

  setTarget(t) {
    this.target = t ? { ...t, req: [...t.req], allow: [...t.allow] } : null;
    this.episodes = []; // what was struck before the target changed can't count for it
  }

  /** Ignore onsets for the next `sec` seconds (the app is playing sound itself). */
  mute(sec) {
    this.muteUntil = Math.max(this.muteUntil, this.pos + Math.round(sec * this.rate));
    this.episodes = [];
  }

  /** Copy `n` samples starting at absolute time `t` out of the ring. */
  read(t, n) {
    const out = this.lin;
    const mask = this.size - 1;
    for (let i = 0; i < n; i++) out[i] = this.ring[(t + i) & mask];
    return out;
  }

  push(chunk) {
    const mask = this.size - 1;
    for (let i = 0; i < chunk.length; i++) {
      this.ring[(this.pos + i) & mask] = chunk[i];
    }
    this.pos += chunk.length;
    while (this.nextOnset <= this.pos) {
      const start = this.nextOnset - this.onsets.len;
      const t = this.nextOnset;
      const frame = this.read(start, this.onsets.len);
      if (this.onsets.step(frame, 0, t)) this.onset(start + this.onsets.len / 2);
      this.nextOnset += this.onsets.hop;
    }
    while (this.nextTick <= this.pos) {
      this.tick(this.nextTick);
      this.nextTick += this.hop;
    }
  }

  onset(t0) {
    this.stats.onsets++;
    if (t0 < this.muteUntil) return;
    this.h.onOnset?.({ t: t0 / this.rate });
    const o = this.o;
    const pre = t0 - Math.round(o.guardPre * this.rate);
    const ep = {
      t0,
      start: t0 + Math.round(o.guardPost * this.rate),
      pre: this.bands.map((b) => {
        const from = pre - b.len;
        return from >= 0 && this.pos - from < this.size ? b.spectrum(this.read(from, b.len), 0) : new Float64Array(b.nb);
      }),
      step: 0,
      h: null,
      run: 0,
      last: null,
    };
    this.episodes.push(ep);
    if (this.episodes.length > o.maxEpisodes) this.episodes.splice(1, 1); // keep the first of a cluster (arpeggios) and the latest
  }

  tick(now) {
    if (!this.episodes.length) return;
    const o = this.o;
    const t1 = performance.now();
    const endAt = Math.round(o.episode * this.rate);
    const nb = this.bands.length;
    let slide = null; // the full window ending now, shared by every episode past its steps
    for (const ep of [...this.episodes]) {
      if (!this.episodes.includes(ep)) continue;
      const elapsed = now - ep.start;
      if (elapsed > endAt) {
        this.finish(ep);
        continue;
      }
      let k = -1;
      let post;
      if (ep.step < nb) {
        // the longest window that now fits after the onset
        for (let s = nb - 1; s >= ep.step; s--) {
          if (this.bands[s].len <= elapsed) {
            k = s;
            break;
          }
        }
        if (k < 0) continue;
        ep.step = k + 1;
        const band = this.bands[k];
        post = band.spectrum(this.read(ep.start, band.len), 0, this.post[k]);
        if (k === nb - 1) this.observeTuning(band); // the first full window after the strike
      } else {
        k = nb - 1;
        if (!slide) slide = this.full.spectrum(this.read(now - this.full.len, this.full.len), 0, this.slide);
        post = slide;
      }
      this.stats.evals++;
      this.evaluate(ep, k, post, now);
      if (!this.episodes.length) break; // matched
    }
    this.stats.ms += performance.now() - t1;
  }

  evaluate(ep, k, post, now) {
    const o = this.o;
    const band = this.bands[k];
    const pre = ep.pre[k];
    let v = post;
    if (o.ring) band.setRing(pre, o);
    else {
      // hard subtraction of what rang before
      band.setRing(null, o);
      v = this.diff[k];
      for (let b = 0; b < band.nb; b++) {
        const d = post[b] - o.subtract * pre[b];
        v[b] = d > 0 ? d : 0;
      }
    }
    // warm start from the previous window of the same length
    const h = band.decompose(v, o, ep.hk === k ? ep.h : null);
    ep.h = h;
    ep.hk = k;
    const p = profile(h, o.noteLo, o, band.nNotes);
    const verdict = this.target ? (o.compare ? this.compare(band, v, h, p) : judge(p, this.target, o)) : null;
    ep.last = { p, h: h.slice(0, band.nNotes), verdict, k, t: now };
    if (verdict?.ok) {
      ep.run++;
      if (ep.run >= o.confirm) {
        this.episodes = [];
        const target = this.target;
        this.target = null; // one chord, one match
        this.h.onMatch?.({
          id: target.id,
          t0: ep.t0 / this.rate,
          at: now / this.rate,
          latency: (now - ep.t0) / this.rate,
          window: band.len / this.rate,
          s: Array.from(p.s),
        });
        this.settleTuning();
      }
    } else ep.run = 0;
  }

  /**
   * Model comparison: refit the spectrum with only the target's pitch classes,
   * then with each rival's, and see which explains it best. Each pitch class
   * a model may use costs `lambda` (a share of the spectrum), so a chord with
   * more notes only wins when the extra notes are really there.
   */
  compare(band, v, h, p) {
    const o = this.o;
    const T = this.target;
    // quick check first: an essential tone that isn't there at all
    const missing = T.req.filter((pc) => p.s[pc] < o.pre);
    if (missing.length) return { ok: false, missing, extra: [] };
    let E = 0;
    for (let b = 0; b < band.nb; b++) E += v[b];
    if (E <= 0) return { ok: false, missing: T.req, extra: [] };
    const tmp = (this.tmpH ||= new Float64Array(256));
    const score = (mask) => band.fit(v, mask, o, h, tmp) / E + o.lambda * popcount(mask);
    const mine = score(T.mask);
    // the strike must bring the chord: notes, not just what was ringing before (or noise),
    // have to carry a fair share of the sound. Otherwise a late onset inside a chord
    // that is already sounding would be judged on scraps.
    let notesE = 0;
    let otherE = 0;
    for (let j = 0; j < band.notes.length; j++) {
      if (j < band.nNotes) notesE += tmp[j];
      else otherE += tmp[j];
    }
    if (band.ring) otherE += tmp[band.notes.length];
    if (notesE < o.fresh * (notesE + otherE)) return { ok: false, missing: [], extra: [], stale: true };
    // anything at all: the free fit with every pitch class
    let best = { name: null, mask: 0xfff, score: band.divergence(v, h, o.floor * this.vmax(v, band.nb)) / E + o.lambda * 12 };
    const bestH = (this.bestH ||= new Float64Array(256));
    for (const r of T.rivals) {
      const sc = score(r.mask);
      if (sc < best.score) {
        best = { name: r.name, mask: r.mask, score: sc };
        bestH.set(tmp.subarray(0, band.notes.length + 1));
      }
    }
    // short windows blur neighbouring semitones in the middle of the keyboard: they must win clearly
    let need = o.margin + o.marginShort * (this.full.len / band.len - 1);
    // a rival that wins only with notes sitting exactly on the 3rd, 5th or 6th partial of keys
    // the player was shown (a 12th above A3 is E5: is it a note, or A3 ringing brightly?)
    // has to win by more: pianos differ a lot in how loud those partials are
    // (only when every essential tone of the target is clearly there: D's 5th partial is an F#,
    // and a Dsus4 without its G must never be let off because of it)
    const clear = T.req.every((pc) => p.s[pc] >= o.overtoneReq);
    if (clear && best.mask !== 0xfff && T.notes?.length && this.overtonesOnly(band, best.mask & ~T.mask, bestH, T.notes)) need -= o.overtone;
    const ok = best.score - mine >= need;
    const extra = ok ? [] : pcsOf(best.mask & ~T.mask);
    const miss = ok ? [] : pcsOf(T.mask & ~best.mask).filter((pc) => T.req.includes(pc));
    return { ok, missing: miss, extra, heard: ok ? null : best.name, fit: mine, rival: best.score };
  }

  /** Is all of the rival's activation for these extra pitch classes on overtones of the shown notes? */
  overtonesOnly(band, extra, h, shown) {
    if (!extra) return false;
    const over = new Set();
    for (const m of shown) for (const iv of [19, 28, 31]) over.add(m + iv);
    let all = 0;
    let on = 0;
    for (let j = 0; j < band.nNotes; j++) {
      const m = band.notes[j].midi;
      if (!(extra & (1 << m % 12)) || !(h[j] > 0)) continue;
      all += h[j];
      if (over.has(m)) on += h[j];
    }
    return all > 0 && on >= 0.75 * all;
  }

  vmax(v, n) {
    let m = 0;
    for (let b = 0; b < n; b++) if (v[b] > m) m = v[b];
    return m;
  }

  finish(ep) {
    this.episodes = this.episodes.filter((e) => e !== ep);
    const r = ep.last;
    if (r) this.h.onHeard?.(this.describe(r));
    if (!this.episodes.length) this.settleTuning();
  }

  /** What an evaluation heard, for display. */
  describe(r) {
    const o = this.o;
    // the notes that stand out in their register
    const notes = [];
    let maxUp = 0;
    let maxLow = 0;
    for (let j = 0; j < r.h.length; j++) {
      if (o.noteLo + j >= o.split) maxUp = Math.max(maxUp, r.h[j]);
      else maxLow = Math.max(maxLow, r.h[j]);
    }
    for (let j = 0; j < r.h.length; j++) {
      const m = o.noteLo + j;
      const ref = m >= o.split ? maxUp : maxLow;
      if (ref > 0 && (r.h[j] / ref) ** o.pcPow >= (m >= o.split ? o.off : o.offLow)) notes.push(m);
    }
    const bass = notes.length ? notes[0] % 12 : null;
    return {
      // the rival chord that explained it best, when one beat the target; else a name from the pitch classes
      name: r.verdict?.heard || nameChord(r.p.s, o, bass),
      notes,
      s: Array.from(r.p.s),
      missing: r.verdict?.missing || [],
      extra: r.verdict?.extra || [],
      id: this.target?.id,
    };
  }

  /** The current state of the latest episode, for a live display. */
  peek() {
    const ep = this.episodes[this.episodes.length - 1];
    return ep?.last ? this.describe(ep.last) : null;
  }
}
