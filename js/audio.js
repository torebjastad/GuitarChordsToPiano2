// Web Audio: a soft felt-piano synth for chords, a woodblock-ish metronome,
// and a lookahead clock that keeps clicks sample-accurate.

class AudioEngine {
  constructor() {
    this.ctx = null;
  }

  ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      const ctx = new AC({ latencyHint: 'interactive' });
      this.ctx = ctx;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -16;
      comp.knee.value = 18;
      comp.ratio.value = 3.5;
      comp.attack.value = 0.004;
      comp.release.value = 0.25;
      comp.connect(ctx.destination);
      this.out = ctx.createGain();
      this.out.gain.value = 0.9;
      this.out.connect(comp);
      // tiny room for warmth
      this.room = ctx.createConvolver();
      this.room.buffer = this.impulse(1.6);
      const wet = ctx.createGain();
      wet.gain.value = 0.16;
      this.room.connect(wet).connect(this.out);
      this.piano = ctx.createGain();
      this.piano.gain.value = 0.55;
      this.piano.connect(this.out);
      this.piano.connect(this.room);
      this.clickBus = ctx.createGain();
      this.clickBus.connect(this.out);
    }
    try {
      // iOS: play even when the ring/silent switch is on
      if (navigator.audioSession) navigator.audioSession.type = 'playback';
    } catch {
      /* not supported */
    }
    if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
    return this.ctx;
  }

  get now() {
    return this.ctx ? this.ctx.currentTime : 0;
  }

  impulse(seconds) {
    const ctx = this.ctx;
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2);
    }
    return buf;
  }

  note(midi, t, dur = 1.6, vel = 0.7) {
    const ctx = this.ctx;
    if (!ctx) return;
    const f = 440 * Math.pow(2, (midi - 69) / 12);
    const amp = ctx.createGain();
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 0.4;
    const bright = Math.min(9000, f * 7 + 600);
    lp.frequency.setValueAtTime(bright, t);
    lp.frequency.exponentialRampToValueAtTime(Math.max(f * 1.6, 380), t + 1.2);
    const decay = Math.max(1.2, 4.2 - (midi - 40) * 0.05);
    const peak = vel * (midi < 48 ? 0.5 : 0.38);
    const hold = Math.max(0.05, dur);
    amp.gain.setValueAtTime(0.0001, t);
    amp.gain.exponentialRampToValueAtTime(peak, t + 0.006);
    amp.gain.setTargetAtTime(peak * 0.35, t + 0.006, 0.16);
    if (hold > 0.45) amp.gain.setTargetAtTime(0.0001, t + 0.45, decay / 3.5);
    amp.gain.setTargetAtTime(0.0001, t + hold, 0.08);
    const end = t + Math.min(hold, decay) + 0.5;
    lp.connect(amp).connect(this.piano);
    const partials = [
      ['triangle', 1, 1],
      ['sine', 2, 0.32],
      ['sine', 3, 0.08],
      ['sine', 1.003, 0.5],
    ];
    for (const [type, mult, g] of partials) {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = f * mult;
      const og = ctx.createGain();
      og.gain.value = g;
      o.connect(og).connect(lp);
      o.start(t);
      o.stop(end + 0.4);
    }
  }

  chord(notes, t = this.now + 0.01, dur = 1.6) {
    if (!this.ensure()) return;
    const sorted = [...notes].sort((a, b) => a - b);
    sorted.forEach((m, k) => this.note(m, t + k * 0.012, dur, k === sorted.length - 1 ? 0.72 : 0.62));
  }

  click(t, accent = false, volume = 0.6) {
    const ctx = this.ctx;
    if (!ctx || volume <= 0) return;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = accent ? 2500 : 1800;
    bp.Q.value = 6;
    o.type = 'square';
    o.frequency.value = accent ? 1250 : 900;
    const v = volume * (accent ? 0.9 : 0.55);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(v, t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
    o.connect(bp).connect(g).connect(this.clickBus);
    o.start(t);
    o.stop(t + 0.07);
  }
}

export const audio = new AudioEngine();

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
    this.songStart = beat;
    this.anchorTime = ctx.currentTime + 0.1;
    this.anchorBeat = beat - countIn;
    this.nextBeat = Math.ceil(this.anchorBeat - 1e-6);
    this.running = true;
    clearInterval(this.timer);
    this.timer = setInterval(() => this.tick(), 25);
    this.tick();
  }
  beatAt(t) {
    return this.anchorBeat + ((t - this.anchorTime) * this.bpm) / 60;
  }
  timeOf(b) {
    return this.anchorTime + ((b - this.anchorBeat) * 60) / this.bpm;
  }
  position() {
    return this.running ? this.beatAt(audio.now) : this.anchorBeat;
  }
  setBpm(bpm) {
    if (this.running) {
      const t = audio.now;
      this.anchorBeat = this.beatAt(t);
      this.anchorTime = t;
    }
    this.bpm = bpm;
  }
  jump(beat) {
    const t = audio.now + 0.05;
    this.anchorBeat = beat;
    this.anchorTime = t;
    this.songStart = Math.min(this.songStart, beat);
    this.nextBeat = Math.ceil(beat - 1e-6);
  }
  tick() {
    if (!this.running) return;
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
