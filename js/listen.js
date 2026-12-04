// Listening to the piano: the microphone, an AudioWorklet that hands its
// samples to a worker, and the worker running the chord detector
// (chord-detect.js). The page only sets what to listen for and hears back
// when it was played.
//
//   const ear = new Ear({ onMatch, onHeard, onLevel, onState });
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

export class Ear {
  constructor(handlers = {}) {
    this.h = handlers;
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
    try {
      // iOS: recording and playing at once (Legato's own audio follows this session)
      try {
        if (navigator.audioSession) navigator.audioSession.type = 'play-and-record';
      } catch {
        /* not supported */
      }
      // music, not a phone call: no echo cancelling, noise suppression or gain riding,
      // which all eat sustained tones
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
      });
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC({ latencyHint: 'interactive' });
      await this.ctx.audioWorklet.addModule(new URL('./mic-worklet.js', import.meta.url));
      const src = this.ctx.createMediaStreamSource(this.stream);
      this.node = new AudioWorkletNode(this.ctx, 'legato-mic', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
      // the node has to be pulled to run: into a muted gain, so nothing is heard
      const sink = this.ctx.createGain();
      sink.gain.value = 0;
      src.connect(this.node).connect(sink).connect(this.ctx.destination);
      this.src = src;
      this.sink = sink;

      this.worker = new Worker(new URL('./listen-worker.js', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e) => this.message(e.data);
      this.worker.onerror = (e) => {
        this.stop();
        this.set('error', 'The listener could not start' + (e.message ? `: ${e.message}` : '.'));
      };
      const ch = new MessageChannel();
      this.node.port.postMessage({ port: ch.port1 }, [ch.port1]);
      this.worker.postMessage({ type: 'init', rate: this.ctx.sampleRate, port: ch.port2, opts: this.opts, debug: this.debug }, [ch.port2]);
      if (this.ctx.state !== 'running') {
        // without a tap, some browsers keep audio suspended (and the promise pending)
        await Promise.race([this.ctx.resume(), new Promise((r) => setTimeout(r, 1500))]);
        if (this.ctx.state !== 'running') throw new Error('audio needs a tap to start');
      }
      // a microphone that goes away (unplugged, taken by another app) stops listening
      this.stream.getAudioTracks().forEach((t) =>
        t.addEventListener('ended', () => {
          if (this.state === 'on') {
            this.stop();
            this.set('error', 'The microphone stopped.');
          }
        }),
      );
      this.set('on');
      if (this.target) this.listenFor(this.target);
    } catch (err) {
      this.stop(true);
      const denied = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
      this.set('error', denied ? 'Microphone access was not allowed.' : `Couldn’t start the microphone${err?.message ? `: ${err.message}` : '.'}`);
    }
  }

  stop(quiet = false) {
    try {
      this.stream?.getTracks().forEach((t) => t.stop());
    } catch {
      /* already gone */
    }
    try {
      this.node?.disconnect();
      this.src?.disconnect();
      this.sink?.disconnect();
    } catch {
      /* already disconnected */
    }
    this.worker?.terminate();
    this.ctx?.close().catch(() => {});
    this.stream = this.ctx = this.worker = this.node = this.src = this.sink = null;
    try {
      if (navigator.audioSession && navigator.audioSession.type === 'play-and-record') navigator.audioSession.type = 'playback';
    } catch {
      /* not supported */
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
