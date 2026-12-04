// The listening worker: microphone samples come straight from the audio
// thread (mic-worklet.js) over a MessagePort; chord-detect.js works out what
// was played; results go to the page. It also keeps the last 20 seconds, so
// a take can be saved as a WAV file for tuning the detector on real pianos.
import { ChordListener } from './chord-detect.js';

let ear = null;
let rate = 48000;
let rec = null; // ring of the last seconds, 16-bit
let recPos = 0;
const log = []; // what happened, for the saved take
let level = 0;
let peak = 0;
let lastLevel = 0;
let lastPeek = 0;
let debug = false;

const post = (m) => self.postMessage(m);
const now = () => (ear ? ear.pos / rate : 0);
const note = (e) => {
  log.push({ t: +now().toFixed(3), ...e });
  if (log.length > 400) log.shift();
};

self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') {
    rate = m.rate;
    ear = new ChordListener(
      rate,
      {
        onMatch: (x) => {
          note({ ev: 'match', id: x.id, ms: Math.round(x.latency * 1000) });
          post({ type: 'match', ...x });
        },
        onHeard: (x) => {
          note({ ev: 'heard', name: x.name, notes: x.notes });
          post({ type: 'heard', ...x });
        },
        onOnset: (x) => {
          note({ ev: 'onset' });
          post({ type: 'onset', ...x });
        },
        onTuning: (cents) => {
          note({ ev: 'tuning', cents: +cents.toFixed(1) });
          post({ type: 'tuning', cents });
        },
      },
      m.opts || {},
    );
    rec = new Int16Array(Math.round(rate * (m.recordSeconds || 20)));
    recPos = 0;
    debug = !!m.debug;
    m.port.onmessage = (ev) => feed(ev.data);
    post({ type: 'ready', rate });
  } else if (!ear) {
    return;
  } else if (m.type === 'target') {
    ear.setTarget(m.target);
    note({ ev: 'target', target: m.target });
  } else if (m.type === 'mute') {
    ear.mute(m.sec);
  } else if (m.type === 'opts') {
    Object.assign(ear.o, m.opts);
  } else if (m.type === 'debug') {
    debug = !!m.on;
  } else if (m.type === 'dump') {
    const wav = toWav();
    post({ type: 'dump', wav }, [wav]);
  }
};

function feed(chunk) {
  const t0 = performance.now();
  ear.push(chunk);
  // keep the take
  for (let i = 0; i < chunk.length; i++) {
    const v = Math.max(-1, Math.min(1, chunk[i]));
    rec[recPos] = v * 32767;
    recPos = (recPos + 1) % rec.length;
  }
  // input level, about 15 times a second
  let s = 0;
  for (let i = 0; i < chunk.length; i++) {
    s += chunk[i] * chunk[i];
    peak = Math.max(peak, Math.abs(chunk[i]));
  }
  level = Math.max(level * 0.8, Math.sqrt(s / chunk.length));
  const t = performance.now();
  if (t - lastLevel > 66) {
    lastLevel = t;
    post({ type: 'level', rms: level, peak, cpu: ear.stats.ms });
    peak = 0;
  }
  if (debug && t - lastPeek > 120) {
    lastPeek = t;
    const p = ear.peek();
    if (p) post({ type: 'peek', ...p, cents: ear.cents, took: t - t0 });
  }
}

/** The last seconds as a mono 16-bit WAV, with what happened in a "lgto" chunk (JSON). */
function toWav() {
  const n = Math.min(rec.length, ear.pos);
  const pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) pcm[i] = rec[(recPos - n + i + rec.length) % rec.length];
  const start = now() - n / rate;
  const meta = new TextEncoder().encode(JSON.stringify({ rate, start: +start.toFixed(3), cents: ear.cents, opts: ear.o, log }));
  const metaLen = meta.length + (meta.length & 1);
  const size = 44 + pcm.byteLength + 8 + metaLen;
  const buf = new ArrayBuffer(size);
  const v = new DataView(buf);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, size - 8, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, pcm.byteLength, true);
  new Int16Array(buf, 44, n).set(pcm);
  const o = 44 + pcm.byteLength;
  str(o, 'lgto');
  v.setUint32(o + 4, meta.length, true);
  new Uint8Array(buf, o + 8, meta.length).set(meta);
  return buf;
}
