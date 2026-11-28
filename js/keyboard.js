// SVG piano renderers: the large per-hand keyboards, the slim 88-key
// overview strip, and mini keyboards used in the chord editor.
import { mod12, octaveOf } from './music.js';

const WHITE_PC = [0, 2, 4, 5, 7, 9, 11];
const WIDX = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6];
const BLACK_SHIFT = { 1: -0.09, 3: 0.09, 6: -0.11, 8: 0, 10: 0.11 };

export const whiteIndex = (m) => Math.floor(m / 12) * 7 + WIDX[mod12(m)];
export const whiteMidi = (w) => Math.floor(w / 7) * 12 + WHITE_PC[((w % 7) + 7) % 7];
export const isBlackPc = (pc) => pc === 1 || pc === 3 || pc === 6 || pc === 8 || pc === 10;

export const LOWEST = 21; // A0
export const HIGHEST = 108; // C8

function blackCenter(m, w0, kw) {
  const boundary = whiteIndex(m - 1) + 1;
  return (boundary - w0 + BLACK_SHIFT[mod12(m)]) * kw;
}

/** Centre x of a key (white or black) in a keyboard starting at white index w0. */
export function keyX(m, w0, kw) {
  return isBlackPc(mod12(m)) ? blackCenter(m, w0, kw) : (whiteIndex(m) + 0.5 - w0) * kw;
}

const r1 = (x) => Math.round(x * 10) / 10;

/**
 * Large keyboard for one hand.
 * o = { width, height, w0, n, on: [{ midi, finger, label }], ghost: Map<midi, finger> (keys of the
 *       next chord not played now), hold: Map<midi, finger> (keys in both chords), fingers: bool, uid }
 *
 * Now: the key is filled and a solid dot carries the finger number.
 * Next: a white ring at the top of the key carries the finger to use next. A white key whose
 * black neighbour also has a ring gets its ring nudged down just enough that the two don't overlap.
 */
export function keyboardSVG(o) {
  const { width: W, height: H, w0, n } = o;
  const kw = W / n;
  const bw = kw * 0.6;
  const bh = H * 0.6;
  const felt = Math.max(3, H * 0.035);
  const onMap = new Map(o.on.map((x) => [x.midi, x]));
  const first = Math.floor(w0) - 1;
  const last = Math.ceil(w0 + n) + 1;
  const out = [];
  const uid = o.uid || 'kb';
  out.push(`<defs>
    <linearGradient id="${uid}-sh" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="st-sh0"/><stop offset=".22" class="st-sh1"/><stop offset="1" class="st-sh2"/></linearGradient>
    <linearGradient id="${uid}-eb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="st-eb0"/><stop offset="1" class="st-eb1"/></linearGradient>
  </defs>`);

  const markers = [];
  const rad = Math.max(7, Math.min(kw * 0.41, 16));
  const fs = Math.max(10, Math.min(rad * 1.2, 16));

  // white keys
  for (let w = first; w <= last; w++) {
    const m = whiteMidi(w);
    if (m < LOWEST || m > HIGHEST) continue;
    const x = (w - w0) * kw;
    const on = onMap.get(m);
    out.push(`<rect class="kw${on ? ' on' : ''}" x="${r1(x + 0.6)}" y="0" width="${r1(kw - 1.2)}" height="${r1(H - 0.5)}" rx="${r1(Math.min(6, kw * 0.16))}"/>`);
    const cx = x + kw / 2;
    if (on || o.ghost.has(m)) {
      markers.push({ cx, cy: H - rad - Math.max(5, kw * 0.18), m, on, black: false });
    } else if (mod12(m) === 0) {
      out.push(`<text class="clabel${m === 60 ? ' mid' : ''}" x="${r1(cx)}" y="${r1(H - Math.max(6, kw * 0.22))}">C${octaveOf(m)}</text>`);
    }
  }
  out.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="url(#${uid}-sh)" pointer-events="none"/>`);

  // black keys
  for (let w = first; w <= last; w++) {
    const m = whiteMidi(w) + 1;
    if (!isBlackPc(mod12(m)) || m < LOWEST || m > HIGHEST) continue;
    const cx = blackCenter(m, w0, kw);
    const x = cx - bw / 2;
    if (x > W || x + bw < 0) continue;
    const on = onMap.get(m);
    out.push(`<rect class="kbk${on ? ' on' : ''}" x="${r1(x)}" y="-2" width="${r1(bw)}" height="${r1(bh + 2)}" rx="${r1(Math.min(4, bw * 0.18))}" ${on ? '' : `fill="url(#${uid}-eb)"`}/>`);
    out.push(`<rect class="kbk-hi" x="${r1(x + bw * 0.14)}" y="${r1(felt)}" width="${r1(bw * 0.72)}" height="${r1(bh * 0.86 - felt)}" rx="${r1(bw * 0.12)}"/>`);
    if (on || o.ghost.has(m)) markers.push({ cx, cy: bh - rad - Math.max(4, bw * 0.16), m, on, black: true });
  }
  out.push(`<rect class="felt" x="0" y="0" width="${W}" height="${r1(felt)}"/>`);

  // next-chord rings sit in a row along the top of the keys
  const rr = Math.max(6.5, Math.min(rad - 1.2, kw * 0.38));
  const nextKeys = [...o.ghost.keys(), ...o.hold.keys()];
  const topY = felt + rr + 2;
  const nextRing = (m, finger) => {
    const black = isBlackPc(mod12(m));
    const cx = keyX(m, w0, kw);
    // a white key's ring moves down just enough to clear a neighbouring black key's ring
    let cy = topY;
    if (!black) {
      for (const n of nextKeys) {
        if (!isBlackPc(mod12(n))) continue;
        const dx = Math.abs(keyX(n, w0, kw) - cx);
        const need = 2 * rr + 1.5;
        if (dx < need) cy = Math.max(cy, topY + Math.sqrt(need * need - dx * dx));
      }
    }
    const f = o.fingers ? finger : '';
    const fz = Math.min(fs * 0.86, rr * 1.35);
    const num = f ? `<text class="gfn" y="${r1(fz * 0.36)}" font-size="${r1(fz)}">${f}</text>` : '';
    return `<g transform="translate(${r1(cx)} ${r1(cy)})"><g class="mk ghost"><circle class="ring" r="${r1(rr)}"/>${num}</g></g>`;
  };

  // markers
  for (const k of markers) {
    const g = [];
    const hold = k.on && o.hold.has(k.m);
    if (k.on) {
      g.push(`<circle class="dot" r="${r1(rad)}"/>`);
      const txt = o.fingers ? k.on.finger : '';
      if (txt) g.push(`<text class="fn" y="${r1(fs * 0.36)}" font-size="${r1(fs)}">${txt}</text>`);
      if (k.on.label) {
        g.push(`<text class="nl${k.black ? ' on-black' : ''}" y="${r1(-rad - 6)}" font-size="${r1(Math.max(9, fs * 0.78))}">${k.on.label}</text>`);
      }
      out.push(`<g transform="translate(${r1(k.cx)} ${r1(k.cy)})"><g class="mk on">${g.join('')}</g></g>`);
      // the same key again in the next chord: it gets its ring at the top as well
      if (hold) out.push(nextRing(k.m, o.hold.get(k.m)));
    } else {
      out.push(nextRing(k.m, o.ghost.get(k.m)));
    }
  }
  return out.join('');
}

/** Slim full-range strip: shows where each hand is on the 88 keys. */
export function overviewSVG(o) {
  const { width: W, height: H } = o;
  const w0 = whiteIndex(LOWEST);
  const n = whiteIndex(HIGHEST) - w0 + 1;
  const kw = W / n;
  const keyH = H - 11;
  const out = [];
  for (let w = 0; w < n; w++) {
    out.push(`<rect class="ow" x="${r1(w * kw + 0.25)}" y="0" width="${r1(kw - 0.5)}" height="${keyH}" rx="0.8"/>`);
  }
  for (let w = 0; w < n; w++) {
    const m = whiteMidi(w + w0) + 1;
    if (!isBlackPc(mod12(m)) || m > HIGHEST) continue;
    const cx = blackCenter(m, w0, kw);
    out.push(`<rect class="ob" x="${r1(cx - kw * 0.32)}" y="0" width="${r1(kw * 0.64)}" height="${r1(keyH * 0.6)}"/>`);
  }
  const win = (cls, w) => {
    if (!w) return;
    const x = (w[0] - w0) * kw;
    out.push(`<rect class="owin ${cls}" x="${r1(x)}" y="0.75" width="${r1(w[1] * kw)}" height="${r1(keyH - 1.5)}" rx="2"/>`);
  };
  win('lh', o.lhWin);
  win('rh', o.rhWin);
  const dot = (cls, m) => {
    const black = isBlackPc(mod12(m));
    const cx = keyX(m, w0, kw);
    out.push(`<circle class="odot ${cls}" cx="${r1(cx)}" cy="${r1(black ? keyH * 0.38 : keyH * 0.74)}" r="${r1(Math.max(1.6, kw * 0.3))}"/>`);
  };
  (o.lh || []).forEach((m) => dot('lh', m));
  (o.rh || []).forEach((m) => dot('rh', m));
  for (let oct = 1; oct <= 7; oct++) {
    const m = 12 * (oct + 1);
    const x = (whiteIndex(m) - w0 + 0.5) * kw;
    out.push(`<text class="olabel${oct === 4 ? ' mid' : ''}" x="${r1(x)}" y="${H - 1}">C${oct}</text>`);
  }
  return out.join('');
}

/** Small flat keyboard (editor cards). */
export function miniSVG(o) {
  const { width: W, height: H, w0, n } = o;
  const kw = W / n;
  const rh = new Set(o.rh || []);
  const lh = new Set(o.lh || []);
  const out = [];
  for (let w = 0; w < n; w++) {
    const m = whiteMidi(w + w0);
    const cls = rh.has(m) ? ' rh' : lh.has(m) ? ' lh' : '';
    out.push(`<rect class="mw${cls}" x="${r1(w * kw + 0.4)}" y="0" width="${r1(kw - 0.8)}" height="${H}" rx="1.5"/>`);
  }
  for (let w = -1; w < n; w++) {
    const m = whiteMidi(w + w0) + 1;
    if (!isBlackPc(mod12(m))) continue;
    const cx = blackCenter(m, w0, kw);
    const cls = rh.has(m) ? ' rh' : lh.has(m) ? ' lh' : '';
    out.push(`<rect class="mb${cls}" x="${r1(cx - kw * 0.31)}" y="0" width="${r1(kw * 0.62)}" height="${r1(H * 0.6)}" rx="1"/>`);
  }
  for (const m of [...rh, ...lh]) {
    const black = isBlackPc(mod12(m));
    if (black) continue;
    const cx = keyX(m, w0, kw);
    out.push(`<circle class="md ${rh.has(m) ? 'rh' : 'lh'}" cx="${r1(cx)}" cy="${r1(H - Math.min(kw * 0.5, 7))}" r="${r1(Math.min(kw * 0.28, 4))}"/>`);
  }
  return out.join('');
}

/**
 * Choose a white-key window [w0, n] that shows `notes` with some padding.
 * minN: minimum white keys visible.
 */
export function windowFor(lo, hi, n) {
  const a = whiteIndex(lo);
  const b = whiteIndex(hi);
  const centre = (a + b + 1) / 2;
  let w0 = Math.round(centre - n / 2);
  // keep at least half a key of air around the notes
  if (a < w0 + 0.5) w0 = a - 1;
  if (b > w0 + n - 1.5) w0 = b - n + 2;
  return w0;
}
