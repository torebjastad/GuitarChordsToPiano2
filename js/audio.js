// Web Audio: the piano, a woodblock-ish metronome, and a lookahead clock that
// keeps clicks sample-accurate.
//
// The piano plays recordings of a real grand: the Salamander Grand Piano V3
// (a Yamaha C5) by Alexander Holm, licensed CC BY 3.0
// (https://creativecommons.org/licenses/by/3.0/), trimmed here to 5 seconds.
// There is one recording every three semitones from A0, so any note is at most
// one semitone from its recording. While a recording is still loading, or if
// it can't be fetched, the note comes from the physical model in piano.js.
import { renderNote, renderRate, frequency, dampTau, NO_DAMPER_FROM } from './piano.js';

// a tenth of a second of silence (8 kHz mono WAV), played to get the sound back on iPhone
const SILENT_WAV = (() => {
  const n = 800;
  const b = new Uint8Array(44 + n);
  const v = new DataView(b.buffer);
  const str = (o, t) => [...t].forEach((c, i) => (b[o + i] = c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + n, true);
  str(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, 8000, true);
  v.setUint32(28, 8000, true);
  v.setUint16(32, 1, true);
  v.setUint16(34, 8, true); // 8-bit: 128 is silence
  str(36, 'data');
  v.setUint32(40, n, true);
  b.fill(128, 44);
  let bin = '';
  b.forEach((x) => (bin += String.fromCharCode(x)));
  return 'data:audio/wav;base64,' + (typeof btoa === 'function' ? btoa(bin) : '');
})();

const MAX_NOTES = 64; // modelled notes kept in memory, roughly 0.4-0.8 MB each

const SAMPLE_DIR = new URL('../samples/piano/', import.meta.url);
const SAMPLE_SECONDS = 5; // the longest chord plus the damper tail
const SAMPLE_GAIN = 0.75;
const MODEL_GAIN = 0.45;
const LETTERS = ['C', 'Cs', 'D', 'Ds', 'E', 'F', 'Fs', 'G', 'Gs', 'A', 'As', 'B'];
/** The recorded key closest to this one (recordings sit on A0, C1, D#1, F#1, A1 ...). */
const sampleFor = (midi) => Math.max(21, Math.min(108, 21 + 3 * Math.round((midi - 21) / 3)));
const sampleFile = (key) => LETTERS[key % 12] + (Math.floor(key / 12) - 1) + '.mp3';

// seeded noise, so the room sounds the same on every load
function noise(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };
}

class AudioEngine {
  /** watch: follow page visibility and taps (the app's engine); off for offline renders. */
  constructor({ watch = true } = {}) {
    this.ctx = null;
    this.gen = 0; // goes up whenever the audio context is replaced
    this.rate = 48000; // render rate until a context tells us the real one
    this.samples = new Map(); // recorded key -> AudioBuffer, or a promise while loading, or null if it failed
    this.decoder = null;
    this.notes = new Map(); // modelled notes: midi -> AudioBuffer, least recently used first
    this.queue = [];
    this.busy = null;
    this.worker = undefined;
    this.voices = new Map(); // midi -> the voice sounding on that key
    this.hiddenAt = 0;
    this.stale = false;
    this.mic = false; // the microphone is using the context (see useMic)
    if (watch && typeof document !== 'undefined') this.watch();
  }

  // ------------------------------------------------------------ context
  //
  // iPhone is fussy about sound. What this has to cope with:
  // - A context may only start from a tap (touchend, click or key; not pointerdown).
  // - After the screen has been off, or another app has had the sound, iOS
  //   often hands back a context that says "running" but stays silent, or one
  //   that is "interrupted". So when the page comes back, the context is
  //   rebuilt on the first tap, a silent clip is played through an <audio>
  //   element (which makes iOS give the page its sound back), and half a
  //   second later the context is checked: if its clock isn't moving it is
  //   rebuilt again on the next tap.
  // - The microphone (listening) needs the "play-and-record" audio session, and
  //   playing alone wants "playback" (which also ignores the silent switch).
  //   Switching under a live context can leave it silent, so the context is
  //   rebuilt whenever the session changes. The microphone uses this same
  //   context (see listen.js), so there is only ever one.

  /** Make sure sound can play. Works best when called from a tap or key press. */
  ensure() {
    const c = this.ctx;
    if (c && (this.stale || c.state === 'closed' || c.state === 'interrupted')) this.replace();
    let fresh = false;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this.setSession(this.mic ? 'play-and-record' : 'playback');
      this.build(new AC({ latencyHint: 'interactive' }));
      fresh = true;
    }
    if (fresh || this.ctx.state !== 'running') {
      this.ctx.resume().catch(() => {});
      this.unlock();
      this.check();
    }
    return this.ctx;
  }

  /** The audio session type on iOS (Safari 17+); other browsers have none. */
  setSession(type) {
    try {
      if (navigator.audioSession && navigator.audioSession.type !== type) navigator.audioSession.type = type;
    } catch {
      /* not supported */
    }
  }

  /**
   * The microphone starts or stops using the context. The audio session
   * changes with it, so the context is rebuilt: right away when this runs in a
   * tap (the new one can start), or on the next tap otherwise.
   */
  useMic(on, { inTap = false } = {}) {
    if (this.mic === on) return this.ctx;
    this.mic = on;
    if (!this.ctx) return inTap ? this.ensure() : null;
    if (inTap) {
      this.replace();
      return this.ensure();
    }
    this.setSession(on ? 'play-and-record' : 'playback');
    this.stale = true;
    return this.ctx;
  }

  /** Play a moment of silence, from a tap: the old trick that makes iOS hand over the sound. */
  unlock() {
    const ctx = this.ctx;
    try {
      const b = ctx.createBuffer(1, 1, ctx.sampleRate);
      const src = ctx.createBufferSource();
      src.buffer = b;
      src.connect(ctx.destination);
      src.start(0);
    } catch {
      /* closed already */
    }
    // an <audio> element brings the page's sound back after another app (or a
    // call, or Siri) took it, which a Web Audio context alone doesn't always do
    if (!/iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent) || !('ontouchend' in document)) return;
    try {
      if (!this.silence) {
        this.silence = new Audio(SILENT_WAV);
        this.silence.setAttribute('playsinline', '');
        this.silence.setAttribute('x-webkit-airplay', 'deny');
        this.silence.preload = 'auto';
      }
      this.silence.currentTime = 0;
      const p = this.silence.play();
      if (p) p.catch(() => {});
    } catch {
      /* not allowed here */
    }
  }

  /** Half a second on: is the context really running? If not, rebuild it on the next tap. */
  check() {
    const ctx = this.ctx;
    const t0 = ctx.currentTime;
    clearTimeout(this.checkTimer);
    this.checkTimer = setTimeout(() => {
      if (this.ctx !== ctx || document.hidden) return;
      if (ctx.state !== 'running' || ctx.currentTime <= t0) this.stale = true;
    }, 500);
  }

  get now() {
    return this.ctx ? this.ctx.currentTime : 0;
  }

  /** Something that keeps nodes on the context (the microphone) hears when it is replaced. */
  onReplace(fn) {
    this.replaceHandlers = this.replaceHandlers || new Set();
    this.replaceHandlers.add(fn);
    return () => this.replaceHandlers.delete(fn);
  }

  replace() {
    const old = this.ctx;
    this.ctx = null;
    this.stale = false;
    this.voices.clear();
    if (old && old.close) old.close().catch(() => {});
    for (const fn of this.replaceHandlers || []) fn();
  }

  watch() {
    document.addEventListener('visibilitychange', () => {
      if (!this.ctx) return;
      if (document.hidden) {
        this.hiddenAt = performance.now();
        this.ctx.suspend().catch(() => {});
      } else {
        if (performance.now() - this.hiddenAt > 800) this.stale = true;
        this.ctx.resume().catch(() => {});
      }
    });
    // back from the app switcher, or from the back/forward cache
    window.addEventListener('pageshow', (e) => {
      if (e.persisted && this.ctx) this.stale = true;
    });
    const wake = () => {
      if (this.ctx && (this.stale || this.ctx.state !== 'running')) this.ensure();
    };
    // only these count as a tap that may start audio on iPhone (pointerdown does not)
    for (const type of ['touchend', 'click', 'keydown']) {
      document.addEventListener(type, wake, { capture: true, passive: true });
    }
  }

  build(ctx) {
    this.ctx = ctx;
    this.gen++;
    // a call, Siri or another app took the sound: start afresh on the next tap
    ctx.onstatechange = () => {
      if (this.ctx === ctx && (ctx.state === 'interrupted' || (ctx.state === 'suspended' && !document.hidden))) this.stale = true;
    };
    this.rate = ctx.sampleRate;
    // only catches peaks; normal playing stays below it, so the decay is untouched
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -4;
    limiter.knee.value = 3;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.15;
    limiter.connect(ctx.destination);
    this.out = ctx.createGain();
    this.out.connect(limiter);
    this.piano = ctx.createGain();
    this.piano.connect(this.out);
    const room = ctx.createConvolver();
    room.buffer = this.roomImpulse(ctx);
    const wet = ctx.createGain();
    wet.gain.value = 0.22; // the recordings carry some of their own room
    this.piano.connect(room);
    room.connect(wet).connect(this.out);
    this.clickBus = ctx.createGain();
    this.clickBus.connect(this.out);
  }

  /**
   * A small, warm room: a few diffuse early reflections, then a tail whose
   * low end rings longer than its high end, as in a furnished room.
   */
  roomImpulse(ctx) {
    const rate = ctx.sampleRate;
    const len = Math.round(rate * 2.2);
    const buf = ctx.createBuffer(2, len, rate);
    const lpA = 1 - Math.exp((-2 * Math.PI * 1400) / rate);
    const early = [
      [0.008, 0.5],
      [0.013, 0.36],
      [0.019, 0.4],
      [0.024, 0.28],
      [0.031, 0.25],
      [0.039, 0.19],
      [0.048, 0.15],
      [0.061, 0.11],
    ];
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      const rnd = noise(ch * 977 + 3);
      // each reflection is a short diffuse burst, a little different in each ear
      early.forEach(([t, g], k) => {
        const at = Math.round((t + (k % 3) * (ch ? 0.0011 : -0.0007)) * rate);
        const side = (k + ch) % 2 ? 1 : 0.7;
        for (let j = 0; j < 48 && at + j < len; j++) d[at + j] += rnd() * g * side * Math.exp(-j / 10);
      });
      let lp = 0;
      const start = Math.round(0.005 * rate);
      for (let i = start; i < len; i++) {
        const t = i / rate;
        const n = rnd();
        lp += lpA * (n - lp);
        const onset = Math.min(1, (t - 0.005) / 0.06);
        const dark = lp * 2.2 * Math.exp((-6.91 * t) / 1.5);
        const bright = (n - lp) * 0.3 * Math.exp((-6.91 * t) / 0.55);
        d[i] += onset * (dark + bright) * 0.22;
      }
    }
    return buf;
  }

  // ------------------------------------------------------------ recordings

  /** Load the recordings these notes need, most urgent first; notes whose recording can't be had get modelled. */
  prepare(midis) {
    const byKey = new Map();
    for (const m of midis) {
      const k = sampleFor(m);
      if (!byKey.has(k)) byKey.set(k, new Set());
      byKey.get(k).add(m);
    }
    for (const [k, notes] of byKey) {
      Promise.resolve(this.loadSample(k)).then((buf) => {
        if (!buf) this.prepareModel([...notes]);
      });
    }
  }

  loadSample(key) {
    if (this.samples.has(key)) return this.samples.get(key);
    const p = fetch(new URL(sampleFile(key), SAMPLE_DIR))
      .then((r) => {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.arrayBuffer();
      })
      .then((data) => this.decode(data))
      .then((buf) => {
        const t = this.trim(buf);
        this.samples.set(key, t);
        return t;
      })
      .catch(() => {
        // offline or blocked: use the model, and try the recording again a little later
        this.samples.set(key, null);
        setTimeout(() => this.samples.get(key) === null && this.samples.delete(key), 20000);
        return null;
      });
    this.samples.set(key, p);
    return p;
  }

  /** Decode with a context of our own, so it works before any tap and survives the live context being replaced. */
  decode(data) {
    if (!this.decoder) {
      const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      this.decoder = new OAC(2, 1, this.rate);
    }
    return new Promise((resolve, reject) => {
      const p = this.decoder.decodeAudioData(data, resolve, reject);
      if (p && p.catch) p.catch(reject);
    });
  }

  newBuffer(channels, length, rate) {
    try {
      return new AudioBuffer({ numberOfChannels: channels, length, sampleRate: rate });
    } catch {
      return (this.ctx || this.decoder).createBuffer(channels, length, rate);
    }
  }

  /** Cut the encoder's lead-in silence (so a chord's notes land together) and keep the first 5 seconds. */
  trim(buf) {
    const rate = buf.sampleRate;
    const chans = Math.min(2, buf.numberOfChannels);
    const src = [];
    for (let c = 0; c < chans; c++) src.push(buf.getChannelData(c));
    const scan = Math.min(src[0].length, rate);
    let peak = 0;
    for (const d of src) for (let i = 0; i < scan; i++) peak = Math.max(peak, Math.abs(d[i]));
    let onset = 0;
    find: for (let i = 0; i < scan; i++) {
      for (const d of src) {
        if (Math.abs(d[i]) > peak * 0.02) {
          onset = i;
          break find;
        }
      }
    }
    onset = Math.max(0, onset - Math.round(0.002 * rate));
    const len = Math.min(src[0].length - onset, Math.round(SAMPLE_SECONDS * rate));
    const out = this.newBuffer(2, len, rate);
    const fade = Math.min(len, Math.round(0.3 * rate));
    for (let c = 0; c < 2; c++) {
      const o = out.getChannelData(c);
      o.set(src[Math.min(c, chans - 1)].subarray(onset, onset + len));
      for (let i = 0; i < fade; i++) o[len - 1 - i] *= i / fade;
    }
    return out;
  }

  // ------------------------------------------------------------ modelled notes (fallback)

  prepareModel(midis) {
    for (const m of midis) {
      if (!this.notes.has(m) && m !== this.busy && !this.queue.includes(m)) this.queue.push(m);
    }
    this.pump();
  }

  pump() {
    if (this.busy != null) return;
    while (this.queue.length && this.notes.has(this.queue[0])) this.queue.shift();
    if (!this.queue.length) return;
    const midi = this.queue.shift();
    const rate = renderRate(midi, this.rate);
    this.busy = midi;
    const w = this.renderer();
    if (w) w.postMessage({ midi, rate });
    else {
      // no worker: render one note per idle moment on the main thread
      const later = window.requestIdleCallback || ((f) => setTimeout(f, 30));
      later(() => this.done(midi, renderNote(midi, rate), rate));
    }
  }

  done(midi, data, rate) {
    if (this.busy === midi) this.busy = null;
    if (!this.notes.has(midi)) this.store(midi, data, rate);
    this.pump();
  }

  renderer() {
    if (this.worker === undefined) {
      try {
        const w = new Worker(new URL('./piano-worker.js', import.meta.url), { type: 'module' });
        w.onmessage = (e) => this.done(e.data.midi, e.data.data, e.data.rate);
        w.onerror = () => {
          // module workers unsupported: fall back to the main thread
          this.worker = null;
          const m = this.busy;
          this.busy = null;
          if (m != null) this.queue.unshift(m);
          this.pump();
        };
        this.worker = w;
      } catch {
        this.worker = null;
      }
    }
    return this.worker;
  }

  store(midi, data, rate) {
    let b = null;
    try {
      b = new AudioBuffer({ length: data.length, sampleRate: rate, numberOfChannels: 1 });
    } catch {
      if (!this.ctx) return null; // older Safari: keep it for when a context exists
      b = this.ctx.createBuffer(1, data.length, rate);
    }
    if (b.copyToChannel) b.copyToChannel(data, 0);
    else b.getChannelData(0).set(data);
    this.notes.set(midi, b);
    while (this.notes.size > MAX_NOTES) this.notes.delete(this.notes.keys().next().value);
    return b;
  }

  buffer(midi) {
    let b = this.notes.get(midi);
    if (b) {
      this.notes.delete(midi); // most recently used goes last
      this.notes.set(midi, b);
      return b;
    }
    // not rendered yet: do it now (a few tens of milliseconds)
    const rate = renderRate(midi, this.rate);
    return this.store(midi, renderNote(midi, rate), rate);
  }

  // ------------------------------------------------------------ playing

  /**
   * Strike one key at time t with velocity vel (0..1) and hold it for dur
   * seconds; then the damper comes down.
   */
  key(midi, t, dur, vel) {
    const ctx = this.ctx;
    if (!ctx) return;
    const rec = this.samples.get(sampleFor(midi));
    const sampled = typeof AudioBuffer !== 'undefined' && rec instanceof AudioBuffer;
    if (!sampled && rec === undefined) this.loadSample(sampleFor(midi));
    const buffer = sampled ? rec : this.buffer(midi);
    if (!buffer) return;
    const rate = sampled ? 2 ** ((midi - sampleFor(midi)) / 12) : 1;
    const f0 = frequency(midi);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = rate;
    // a softer blow meets softer felt, so fewer overtones (renders are struck firmly)
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.Q.value = 0.5;
    const bright = vel >= 0.7 ? 18000 : Math.max(f0 * 5, 18000 * (vel / 0.7) ** 3);
    tone.frequency.value = Math.min(bright, ctx.sampleRate * 0.45);
    const amp = ctx.createGain();
    amp.gain.value = (sampled ? SAMPLE_GAIN : MODEL_GAIN) * (vel / 0.7) ** 2;
    src.connect(tone).connect(amp);
    let last = amp;
    if (!sampled && ctx.createStereoPanner) {
      // the recordings are already in stereo; modelled notes are placed by pitch
      // bass to the left and treble to the right, as the player hears it
      const pan = ctx.createStereoPanner();
      pan.pan.value = Math.max(-0.45, Math.min(0.45, (midi - 64) / 60));
      amp.connect(pan);
      last = pan;
    }
    last.connect(this.piano);
    src.start(t);

    const v = { src, amp, tone, f0, end: t + buffer.duration / rate };
    const prev = this.voices.get(midi);
    if (prev && prev.end > t) this.damp(prev, t, 0.012); // the hammer stops the string it strikes again
    this.voices.set(midi, v);
    if (midi < NO_DAMPER_FROM) this.damp(v, t + dur, dampTau(midi));
    src.onended = () => {
      if (this.voices.get(midi) === v) this.voices.delete(midi);
      last.disconnect();
    };
  }

  /** Bring the damper down: the felt soaks up the upper partials first. */
  damp(v, at, tau) {
    if (at >= v.end) return;
    v.amp.gain.setTargetAtTime(0, at, tau);
    v.tone.frequency.setTargetAtTime(Math.max(v.f0 * 1.5, 250), at, tau * 0.5);
    v.end = at + tau * 9;
    try {
      v.src.stop(v.end);
    } catch {
      /* older Safari allows one stop() only; the gain is already on its way to zero */
    }
  }

  /** Play a chord the way a pianist would: the top note sings a little, the bass is firm, inner notes are softer, and fingers land a few milliseconds apart. */
  chord(notes, t, dur = 1.6) {
    if (!this.ensure()) return;
    // played live (a tap): start right now, fingers nearly together; scheduled: humanise a little more
    const live = t == null;
    const start = live ? this.ctx.currentTime : t;
    const spread = live ? 0.003 : 0.008;
    const sorted = [...new Set(notes)].sort((a, b) => a - b);
    const top = sorted.length - 1;
    // the hands leave the previous chord as this one lands (keys played again are
    // re-struck in key(); notes without dampers ring on, as on a real piano)
    for (const [m, v] of this.voices) {
      if (!sorted.includes(m) && m < NO_DAMPER_FROM) this.damp(v, start + 0.02, dampTau(m));
    }
    // someone listening to the microphone shouldn't take this for the player
    this.onSound?.(start - this.ctx.currentTime + dur + 0.5);
    sorted.forEach((m, k) => {
      const accent = k === top ? 0.08 : k === 0 ? 0.04 : -0.03;
      const vel = 0.6 + accent + (Math.random() - 0.5) * 0.05;
      this.key(m, start + Math.random() * spread, dur, vel);
    });
  }

  /** level: 2 (or true) first beat of the bar, 1 (or false) an accented beat, 0 an unaccented beat in 6/8 and the like. */
  click(t, level = 1, volume = 0.6) {
    const ctx = this.ctx;
    if (!ctx || volume <= 0) return;
    const lv = level === true ? 2 : level === false ? 1 : level;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = [1700, 1900, 2500][lv];
    bp.Q.value = 6;
    o.type = 'square';
    o.frequency.value = [800, 950, 1250][lv];
    const v = volume * [0.38, 0.6, 0.95][lv];
    const len = lv ? 0.05 : 0.04;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(v, t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    o.connect(bp).connect(g).connect(this.clickBus);
    o.start(t);
    o.stop(t + 0.07);
  }
}

export const audio = new AudioEngine();
export { AudioEngine, sampleFor, sampleFile };

/**
 * Beat clock. Positions are in beats; beat 0 is the first chord, the
 * count-in uses negative beats. onBeat(beat, time) fires slightly ahead of
 * time so sounds can be scheduled precisely.
 */
export class Clock {
  constructor(bpm, onBeat) {
    this.bpm = bpm;
    this.onBeat = onBeat;
    this.timer = 0;
    this.running = false;
  }
  start(beat, countIn = 0) {
    const ctx = audio.ensure();
    if (!ctx) return;
    this.gen = audio.gen;
    this.songStart = beat;
    this.anchorTime = ctx.currentTime + 0.1;
    this.anchorBeat = beat - countIn;
    this.nextBeat = Math.ceil(this.anchorBeat - 1e-6);
    this.running = true;
    clearInterval(this.timer);
    this.timer = setInterval(() => this.tick(), 25);
    this.tick();
  }
  /** The audio context was replaced (its time starts again from 0): carry on from the next beat. */
  follow() {
    if (!this.running || this.gen === audio.gen) return;
    this.gen = audio.gen;
    this.anchorBeat = this.nextBeat;
    this.anchorTime = audio.now + 0.08;
  }
  beatAt(t) {
    return this.anchorBeat + ((t - this.anchorTime) * this.bpm) / 60;
  }
  timeOf(b) {
    return this.anchorTime + ((b - this.anchorBeat) * 60) / this.bpm;
  }
  position() {
    this.follow();
    return this.running ? this.beatAt(audio.now) : this.anchorBeat;
  }
  setBpm(bpm) {
    this.follow();
    if (this.running) {
      const t = audio.now;
      this.anchorBeat = this.beatAt(t);
      this.anchorTime = t;
    }
    this.bpm = bpm;
  }
  jump(beat) {
    this.follow();
    const t = audio.now + 0.05;
    this.anchorBeat = beat;
    this.anchorTime = t;
    this.songStart = Math.min(this.songStart, beat);
    this.nextBeat = Math.ceil(beat - 1e-6);
  }
  tick() {
    if (!this.running) return;
    this.follow();
    const horizon = audio.now + 0.12;
    while (this.timeOf(this.nextBeat) < horizon) {
      const b = this.nextBeat++;
      const t = this.timeOf(b);
      if (t >= audio.now - 0.02) this.onBeat(b, t);
    }
  }
  stop() {
    this.running = false;
    clearInterval(this.timer);
  }
}
