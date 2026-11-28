// A piano tone built from the physics of the instrument. Each note is
// rendered once (in a worker when possible) as the sum of its string modes,
// then cached and played back as a buffer, so playing costs almost nothing.
//
// What is modelled, and what it does for the sound:
//
// - Stiff strings. Piano wire resists bending, so partial n sits at
//   n·f0·√(1 + B·n²) rather than n·f0: the overtones run progressively sharp.
//   B is smallest around the bass break and climbs steeply in the treble,
//   where strings are short and thick. This inharmonicity is a large part
//   of what makes a tone sound like a piano rather than an organ.
// - Stretched tuning. Tuners match octaves to those sharp overtones, so the
//   bass is tuned flat and the treble sharp (the Railsback curve).
// - The hammer. It strikes about 1/8 of the way along the string, which
//   weakens the partials near 8, 16, 24... Its felt is soft and its contact
//   lasts a few milliseconds, which rolls off the upper partials, and the felt
//   stiffens as it is compressed, so harder blows are brighter, not only louder.
// - The soundboard. It radiates low frequencies poorly, so bass notes have a
//   weak fundamental and are heard mostly through their overtones. Its
//   irregular resonances make partial levels uneven from note to note.
// - Two-stage decay. Most notes have two or three unison strings, tuned a
//   fraction of a cent apart. While they swing together they drive the bridge
//   hard and lose energy fast (the prompt sound); the out-of-step motion that
//   remains drains slowly (the aftersound). The slight mistuning also makes
//   held notes beat gently, which keeps a sustained chord alive.
// - Frequency-dependent losses. Upper partials die much faster than the
//   fundamental, so the tone darkens as it rings.
// - Longitudinal string motion. In the bass and tenor, the string's
//   stretching adds "phantom" partials at twice the frequency of the
//   transverse ones, slightly below the true overtones. They grow with how
//   hard the key is struck and give low notes their metallic edge.
// - Hammer and keybed noise: a short thump through the low body modes, and a
//   wooden knock that is audible on treble notes.
//
// Numbers come from published measurements of concert grands (Fletcher &
// Rossing, Askenfelt & Jansson, Weinreich, Conklin), smoothed into curves
// across the keyboard.

const TAU = Math.PI * 2;

/** Log-linear interpolation in a [[key, value], ...] table. */
function curve(table, k) {
  if (k <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    const [k1, v1] = table[i];
    if (k <= k1) {
      const [k0, v0] = table[i - 1];
      const u = (k - k0) / (k1 - k0);
      return Math.exp(Math.log(v0) + u * (Math.log(v1) - Math.log(v0)));
    }
  }
  return table[table.length - 1][1];
}

// inharmonicity coefficient B by key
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
// how fast the fundamental's prompt sound decays, in dB per second
const DECAY = [
  [21, 3.0],
  [36, 4.5],
  [48, 6.5],
  [60, 9],
  [72, 14],
  [84, 22],
  [96, 38],
  [108, 65],
];
// hammer-string contact time at a medium blow, in seconds
const CONTACT = [
  [21, 4.0e-3],
  [48, 2.6e-3],
  [60, 2.0e-3],
  [72, 1.5e-3],
  [84, 1.1e-3],
  [108, 0.6e-3],
];
// how long the damper takes to silence a note (60 dB), in seconds
const DAMPING = [
  [21, 0.9],
  [40, 0.55],
  [60, 0.32],
  [80, 0.22],
  [88, 0.18],
];

/** Notes from here up have no dampers on a real piano and ring on when released. */
export const NO_DAMPER_FROM = 89;

/** Stretched tuning in cents (Railsback curve). */
export function stretchCents(midi) {
  if (midi < 52) return -0.0265 * (52 - midi) ** 2;
  if (midi > 69) return 0.0125 * (midi - 69) ** 2;
  return 0;
}

export function frequency(midi) {
  return 440 * 2 ** ((midi - 69) / 12 + stretchCents(midi) / 1200);
}

/** Damper time constant for the exponential release (seconds). */
export function dampTau(midi) {
  return curve(DAMPING, midi) / 6.91;
}

/** Sample rate to render a note at: bass notes have nothing above ~10 kHz worth the memory. */
export function renderRate(midi, deviceRate) {
  return midi < 60 ? Math.max(22050, Math.round(deviceRate / 2)) : deviceRate;
}

/** Seconds of sound kept per note: the longest chord plus the damper tail. */
export const NOTE_SECONDS = 4.4;

// small deterministic random numbers, so a note sounds the same every time it is rendered
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const cents = (c) => 2 ** (c / 1200);

/**
 * Add one exponentially decaying sine (a string mode) to the buffer, using
 * the two-term recurrence y[n] = 2r·cos(w)·y[n-1] - r²·y[n-2]. It stops once
 * the mode has decayed below `floor`.
 */
function addMode(out, rate, f, amp, sigma, floor) {
  if (!(amp > floor)) return;
  const w = (TAU * f) / rate;
  const r = Math.exp(-sigma / rate);
  const c1 = 2 * r * Math.cos(w);
  const c2 = r * r;
  const n = Math.min(out.length, Math.ceil((Math.log(amp / floor) / sigma) * rate));
  let y0 = 0;
  let y1 = amp * r * Math.sin(w);
  for (let i = 1; i < n; i++) {
    out[i] += y1;
    const y = c1 * y1 - c2 * y0;
    y0 = y1;
    y1 = y;
  }
}

/** Two-pole resonator over noise, for the hammer thump and the knock. */
function resonate(input, rate, freq, bandwidth) {
  const R = Math.exp((-Math.PI * bandwidth) / rate);
  const a1 = 2 * R * Math.cos((TAU * freq) / rate);
  const a2 = -R * R;
  const out = new Float32Array(input.length);
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < input.length; i++) {
    const y = (1 - R) * input[i] + a1 * y1 + a2 * y2;
    out[i] = y;
    y2 = y1;
    y1 = y;
  }
  return out;
}

const rms = (a, from, to) => {
  let s = 0;
  for (let i = from; i < to; i++) s += a[i] * a[i];
  return Math.sqrt(s / Math.max(1, to - from));
};

/**
 * Render one note, struck with velocity `vel` (0..1), at sample rate `rate`.
 * Returns a mono Float32Array normalised to a common loudness; playback sets
 * the level.
 */
export function renderNote(midi, rate, { vel = 0.72, seconds = NOTE_SECONDS } = {}) {
  const rand = random(midi * 7919 + 101);
  const f0 = frequency(midi);
  const B = curve(INHARMONICITY, midi);
  const strings = midi <= 31 ? 1 : midi <= 44 ? 2 : 3;
  const promptDb = curve(DECAY, midi);
  const len = Math.round(seconds * rate);
  const out = new Float32Array(len);

  // highest partial kept, with a gentle fade below it so nothing aliases
  const top = Math.min(0.45 * rate, 16000);
  const fadeFrom = 0.8 * top;

  // hammer: strike point and the spectral envelope of its force pulse
  const beta = 0.118 + (rand() - 0.5) * 0.012;
  const corner = 280 * (0.75 + 0.7 * vel) * (1 + Math.max(0, midi - 72) / 24);
  const rise = 0.5; // below the corner: radiation still rising with frequency
  const fall = 2.3 - 1.5 * vel; // above it: felt rolloff, shallower when struck harder

  // unison mistuning (cents) for the slowly decaying modes; a single string
  // gets its second polarisation instead
  const detune =
    strings === 1 ? [0.22] : strings === 2 ? [0.5 + rand() * 0.9] : [0.4 + rand() * 0.9, -(0.4 + rand() * 0.9)];

  const partials = [];
  let peak = 0;
  for (let n = 1; n <= 100; n++) {
    const f = n * f0 * Math.sqrt(1 + B * n * n);
    if (f >= top) break;
    const x = f / corner;
    let a = x ** rise / (1 + x ** (rise + fall));
    a *= 0.18 + 0.82 * Math.abs(Math.sin(Math.PI * n * beta)); // strike-point comb
    const y = f / 70;
    a *= (y * y) / (1 + y * y); // soundboard can't radiate the lowest frequencies
    a *= 10 ** (((rand() - 0.5) * 4) / 20); // uneven soundboard response, ±2 dB
    if (f > fadeFrom) a *= 0.5 + 0.5 * Math.cos((Math.PI * (f - fadeFrom)) / (top - fadeFrom));
    partials.push({ n, f, a });
    if (a > peak) peak = a;
  }

  const floor = peak * 2e-5; // about -94 dB: modes stop being computed below this
  const phantomWeight = Math.max(0, Math.min(1, (66 - midi) / 30)) * 0.3 * vel * vel;

  for (const { n, f, a } of partials) {
    if (a < peak * 3e-4) continue; // inaudible next to its neighbours
    const dk = (f - f0) / 1000;
    const prompt = (promptDb * (1 + 0.7 * dk + 0.17 * dk * dk)) / 8.686;
    const after = (promptDb * 0.26 * (1 + 0.6 * dk + 0.15 * dk * dk)) / 8.686;
    const share = 0.08 + rand() * 0.12; // energy left in the slow modes
    addMode(out, rate, f, a * (1 - share), prompt, floor);
    if (detune.length === 2) {
      addMode(out, rate, f * cents(detune[0]), a * share * 0.6, after, floor);
      addMode(out, rate, f * cents(detune[1]), a * share * 0.4, after * 1.15, floor);
    } else {
      addMode(out, rate, f * cents(detune[0]), a * share, after, floor);
    }
    // phantom partial: the product of the mode with itself, so twice the
    // frequency and twice the decay rate
    if (phantomWeight > 0 && n <= 12 && 2 * f < top) {
      addMode(out, rate, 2 * f, phantomWeight * a * (a / peak), 2 * prompt, floor);
    }
  }

  // the hammer stays on the string for a few milliseconds: soften the onset over that time
  const contact = curve(CONTACT, midi) * (1.25 - 0.5 * vel);
  const ramp = Math.max(2, Math.round(contact * rate));
  for (let i = 0; i < ramp && i < len; i++) out[i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / ramp);

  // common loudness: RMS over the first half second, bass voiced a little fuller than treble
  const level = 0.2 * 10 ** ((Math.max(-1.5, Math.min(1.5, (60 - midi) / 24)) * 1) / 20);
  const scale = level / (rms(out, 0, Math.min(len, Math.round(0.5 * rate))) || 1);
  for (let i = 0; i < len; i++) out[i] *= scale;

  // hammer thump through the low body modes, and the knock heard on high notes
  const nlen = Math.min(len, Math.round(0.09 * rate));
  const noise = new Float32Array(nlen);
  const thumpTau = 0.006 + 0.012 * Math.max(0, Math.min(1, (84 - midi) / 60));
  for (let i = 0; i < nlen; i++) noise[i] = (rand() * 2 - 1) * Math.exp(-i / rate / thumpTau);
  const lowA = resonate(noise, rate, 105, 70);
  const lowB = resonate(noise, rate, 230, 140);
  const knock = new Float32Array(nlen);
  for (let i = 0; i < nlen; i++) knock[i] = (rand() * 2 - 1) * Math.exp(-i / rate / 0.0025);
  const click = resonate(knock, rate, Math.min(2400, 0.4 * rate), 1800);
  const body = new Float32Array(nlen);
  for (let i = 0; i < nlen; i++) body[i] = lowA[i] + 0.7 * lowB[i];
  const bodyRms = rms(body, 0, Math.round(0.03 * rate)) || 1;
  const clickRms = rms(click, 0, Math.round(0.006 * rate)) || 1;
  const thumpLevel = level * 0.1 * vel ** 1.5 * (0.6 + 0.8 * Math.max(0, Math.min(1, (72 - midi) / 50)));
  const knockLevel = level * 0.09 * vel * vel * Math.max(0, Math.min(1, (midi - 62) / 30));
  for (let i = 0; i < nlen; i++) {
    out[i] += (body[i] / bodyRms) * thumpLevel + (click[i] / clickRms) * knockLevel;
  }

  // the buffer ends long after any chord is released, but never cut it abruptly
  const tail = Math.round(0.08 * rate);
  for (let i = 0; i < tail; i++) out[len - 1 - i] *= i / tail;
  return out;
}
