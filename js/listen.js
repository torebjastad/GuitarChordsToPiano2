// Listening to the piano: the microphone, an AudioWorklet that hands its
// samples to a worker, and the worker running the chord detector
// (chord-detect.js). The page only sets what to listen for and hears back
// when it was played.
//
//   const ear = new Ear({ onMatch, onHeard, onLevel, onState }, { engine: audio });
//   await ear.start();          // from a tap: asks for the microphone
//   ear.listenFor(target);      // targetFor(...) from chord-detect.js, plus an id
//   ear.mute(1.5);              // the app is about to play sound itself
//   ear.stop();
export { targetFor } from './chord-detect.js';

export const earSupported = () =>
  typeof window !== 'undefined' &&
  !!navigator.mediaDevices?.getUserMedia &&
  typeof AudioWorkletNode !== 'undefined' &&
  typeof Worker !== 'undefined';

const WORKLET = new URL('./mic-worklet.js', import.meta.url);
const withWorklet = new WeakSet(); // contexts the worklet module is already loaded into

export class Ear {
  /**
   * engine: the app's AudioEngine. The microphone then uses its context, so
   * playing and listening share one (on iPhone, two contexts and a changing
   * audio session were what left the sound or the microphone dead).
   */
  constructor(handlers = {}, { engine = null } = {}) {
    this.h = handlers;
    this.engine = engine;
    this.state = 'off'; // off | starting | on | error
    this.stream = null;
    this.ctx = null;
    this.worker = null;
    this.node = null;
    this.target = null;
    this.debug = false;
    this.opts = {};
  }

  get on() {
    return this.state === 'on';
  }

  set(state, detail) {
    this.state = state;
    this.h.onState?.(state, detail);
  }

  async start() {
    if (this.state === 'on' || this.state === 'starting') return;
    if (!earSupported()) {
      this.set('error', 'This browser can’t listen to the microphone.');
      return;
    }
    this.set('starting');
    // Still in the tap (nothing awaited yet): get a context set up for recording,
    // so iOS lets it start. After the permission prompt it would be too late.
    if (this.engine) this.engine.useMic(true, { inTap: true });
    else {
      try {
        if (navigator.audioSession) navigator.audioSession.type = 'play-and-record';
      } catch {
        /* not supported */
      }
      const AC = window.AudioContext || window.webkitAudioContext;
      this.own = new AC({ latencyHint: 'interactive' });
      this.own.resume().catch(() => {});
    }
    try {
      // music, not a phone call: no echo cancelling, noise suppression or gain riding,
      // which all eat sustained tones
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
      });
      if (this.state !== 'starting') return this.stop(true); // turned off while asking
      this.worker = new Worker(new URL('./listen-worker.js', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e) => this.message(e.data);
      this.worker.onerror = (e) => {
        this.stop();
        this.set('error', 'The listener could not start' + (e.message ? `: ${e.message}` : '.'));
      };
      await this.attach();
      if (this.ctx.state !== 'running') {
        // without a tap, some browsers keep audio suspended (and the promise pending)
        await Promise.race([this.ctx.resume(), new Promise((r) => setTimeout(r, 1500))]);
        if (this.ctx.state !== 'running') throw Object.assign(new Error('Tap Auto again to start listening.'), { tapAgain: true });
      }
      // a microphone that goes away (unplugged, taken by another app) stops listening
      this.stream.getAudioTracks().forEach((t) =>
        t.addEventListener('ended', () => {
          if (this.state === 'on') {
            this.stop(true);
            this.set('error', 'The microphone stopped.');
          }
        }),
      );
      // the app rebuilds its context now and then (see audio.js): follow it
      if (this.engine) this.offReplace = this.engine.onReplace(() => setTimeout(() => this.reattach(), 0));
      this.set('on');
      if (this.target) this.listenFor(this.target);
    } catch (err) {
      this.stop(true);
      const denied = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
      this.set(
        'error',
        denied
          ? 'Microphone access was not allowed. Tap Auto again and choose Allow (or allow it in the iPhone’s Settings).'
          : err?.tapAgain
            ? err.message
            : `Couldn’t start the microphone${err?.message ? `: ${err.message}` : '.'}`,
      );
    }
  }

  /** Connect the microphone to the current context and hand its samples to the worker. */
  async attach() {
    const ctx = this.engine ? this.engine.ctx || this.engine.ensure() : this.own;
    if (!ctx) throw new Error('no audio');
    if (!withWorklet.has(ctx)) {
      await ctx.audioWorklet.addModule(WORKLET);
      withWorklet.add(ctx);
    }
    const src = ctx.createMediaStreamSource(this.stream);
    const node = new AudioWorkletNode(ctx, 'legato-mic', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    // the node has to be pulled to run: into a muted gain, so nothing is heard
    const sink = ctx.createGain();
    sink.gain.value = 0;
    src.connect(node).connect(sink).connect(ctx.destination);
    Object.assign(this, { ctx, src, node, sink });
    const ch = new MessageChannel();
    node.port.postMessage({ port: ch.port1 }, [ch.port1]);
    this.worker.postMessage({ type: 'init', rate: ctx.sampleRate, port: ch.port2, opts: this.opts, debug: this.debug }, [ch.port2]);
  }

  detach() {
    try {
      this.node?.port.postMessage({ stop: true });
      this.node?.disconnect();
      this.src?.disconnect();
      this.sink?.disconnect();
    } catch {
      /* already disconnected */
    }
    this.node = this.src = this.sink = this.ctx = null;
  }

  /** The app's context was replaced while listening: carry on on the new one. */
  async reattach() {
    if (this.state !== 'on' || !this.stream) return;
    this.detach();
    try {
      await this.attach();
      if (this.target) this.listenFor(this.target);
    } catch {
      this.stop(true);
      this.set('error', 'Listening stopped. Tap Auto to start again.');
    }
  }

  /** quiet: not from a tap (page hidden, an error), so the context is rebuilt on the next tap instead of now. */
  stop(quiet = false) {
    try {
      this.stream?.getTracks().forEach((t) => t.stop());
    } catch {
      /* already gone */
    }
    this.detach();
    this.offReplace?.();
    this.offReplace = null;
    this.worker?.terminate();
    this.stream = this.worker = null;
    if (this.engine) this.engine.useMic(false, { inTap: !quiet });
    else {
      this.own?.close().catch(() => {});
      this.own = null;
      try {
        if (navigator.audioSession && navigator.audioSession.type === 'play-and-record') navigator.audioSession.type = 'playback';
      } catch {
        /* not supported */
      }
    }
    if (!quiet && this.state !== 'off') this.set('off');
    else this.state = 'off';
  }

  /** What to listen for next: a target from targetFor() with an id (the chord's index). null: nothing. */
  listenFor(target) {
    this.target = target;
    this.worker?.postMessage({ type: 'target', target });
  }

  /** Don't take the next `sec` seconds for playing (Legato is making sound itself). */
  mute(sec) {
    this.worker?.postMessage({ type: 'mute', sec });
  }

  setDebug(on) {
    this.debug = on;
    this.worker?.postMessage({ type: 'debug', on });
  }

  setOptions(opts) {
    Object.assign(this.opts, opts);
    this.worker?.postMessage({ type: 'opts', opts });
  }

  /** The last 20 seconds heard, as a WAV Blob (with a log of what was detected inside). */
  take() {
    return new Promise((resolve, reject) => {
      if (!this.worker) return reject(new Error('Not listening'));
      this.pendingTake = resolve;
      this.worker.postMessage({ type: 'dump' });
    });
  }

  message(m) {
    switch (m.type) {
      case 'match':
        this.h.onMatch?.(m);
        break;
      case 'heard':
        this.h.onHeard?.(m);
        break;
      case 'level':
        this.h.onLevel?.(m);
        break;
      case 'peek':
        this.h.onPeek?.(m);
        break;
      case 'onset':
        this.h.onOnset?.(m);
        break;
      case 'tuning':
        this.h.onTuning?.(m.cents);
        break;
      case 'dump':
        this.pendingTake?.(new Blob([m.wav], { type: 'audio/wav' }));
        this.pendingTake = null;
        break;
    }
  }
}
