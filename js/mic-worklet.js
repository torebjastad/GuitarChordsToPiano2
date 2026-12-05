// Runs on the audio thread: passes the microphone on to the listening worker
// in blocks of 512 samples (about 11 ms), mixed to mono. Nothing else happens
// here, so the audio thread never waits on the analysis.
class MicTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.out = null;
    this.size = 512;
    this.buf = new Float32Array(this.size);
    this.n = 0;
    this.port.onmessage = (e) => {
      if (e.data && e.data.port) this.out = e.data.port;
      if (e.data && e.data.stop) this.done = true; // disconnected: let the node go
    };
  }

  process(inputs) {
    const ch = inputs[0];
    if (this.out && ch && ch.length) {
      const a = ch[0];
      const b = ch.length > 1 ? ch[1] : null;
      for (let i = 0; i < a.length; i++) {
        this.buf[this.n++] = b ? 0.5 * (a[i] + b[i]) : a[i];
        if (this.n === this.size) {
          this.out.postMessage(this.buf, [this.buf.buffer]);
          this.buf = new Float32Array(this.size);
          this.n = 0;
        }
      }
    }
    return !this.done;
  }
}

registerProcessor('legato-mic', MicTap);
