// Piano voicing engine.
//
// For every chord we generate candidate two-hand voicings (right-hand close
// position shapes in every inversion and octave, left-hand bass patterns),
// score each candidate for how natural it is on its own (register, span,
// muddiness), score every pair of consecutive candidates for how far the
// fingers have to travel (voice-leading distance + hand shift), and pick the
// cheapest path through the whole song with dynamic programming (Viterbi).
// User edits are "pins": a pinned hand is fixed and the rest of the song
// re-optimises around it.

import { mod12 } from './music.js';

export const LH_STYLES = [
  { id: 'single', label: 'Root' },
  { id: 'octave', label: 'Octave' },
  { id: 'fifth', label: 'Fifth' },
  { id: 'fifth8', label: '5th + 8ve' },
  { id: 'none', label: 'None' },
];

export const DEFAULT_VOICING = {
  detail: 'full', // 'full' | 'simple'
  lhStyle: 'octave',
  rhShift: 0, // octaves
  lhShift: 0,
  smooth: 0.5, // 0 = stay centred, 1 = move as little as possible
};

const RH_CENTER = 65; // F4: centre of a comfortable right-hand chord
const LH_CENTER = 41; // F2: comfortable bass note

function params(opts) {
  const o = { ...DEFAULT_VOICING, ...opts };
  const s = Math.max(0, Math.min(1, o.smooth));
  return {
    ...o,
    rhTarget: RH_CENTER + 12 * o.rhShift,
    lhTarget: LH_CENTER + 12 * o.lhShift,
    regScale: 1.5 - s,
    moveScale: 0.5 + s,
  };
}

// ---------------------------------------------------------------- shapes

/**
 * What the left hand covers: with a left-hand pattern it plays the bass
 * (the root, or the slash bass); with "None" the right hand must include the
 * slash bass itself, as its lowest note.
 */
function handRoles(chord, style) {
  const lhPlays = style !== 'none';
  return { lhHasRoot: lhPlays && chord.bass === null, bassInRH: !lhPlays && chord.bass !== null };
}

const THIRDS = ['3', 'b3', '2', '4'];

function rhTones(chord, detail, lhHasRoot, bassInRH) {
  let tones = chord.tones;
  if (detail === 'simple') {
    tones = tones.filter((t) => !t.ext && !['6', '7', 'maj7', 'bb7'].includes(t.role));
  }
  const seen = new Set();
  tones = tones.filter((t) => {
    const pc = mod12(t.iv);
    if (seen.has(pc)) return false;
    seen.add(pc);
    return true;
  });
  if (bassInRH) {
    const biv = mod12(chord.bass - chord.root);
    if (!seen.has(biv)) tones = [...tones, { iv: biv, role: 'bass' }];
  }
  // one hand plays at most four notes (five when it also carries the bass)
  const limit = bassInRH ? 5 : 4;
  while (tones.length > limit) {
    let idx = lhHasRoot ? tones.findIndex((t) => t.role === 'R') : -1;
    if (idx < 0) idx = tones.findIndex((t) => t.opt && t.ext);
    if (idx < 0) idx = tones.findIndex((t) => t.role === '5' && t.opt);
    if (idx < 0) idx = tones.findIndex((t) => t.role === '11');
    if (idx < 0) idx = tones.findIndex((t) => t.ext);
    if (idx < 0) {
      for (let k = tones.length - 1; k >= 0; k--) {
        if (!['R', 'bass', ...THIRDS].includes(tones[k].role)) {
          idx = k;
          break;
        }
      }
    }
    if (idx < 0) break;
    tones = tones.filter((_, k) => k !== idx);
  }
  return tones;
}

function rotations(tones, penalty, tag, out, withOctave = false) {
  for (let r = 0; r < tones.length; r++) {
    const b = tones[r];
    const ordered = tones
      .map((t) => ({ role: t.role, off: mod12(t.iv - b.iv) }))
      .sort((x, y) => x.off - y.off);
    const offs = ordered.map((o) => o.off);
    const roles = ordered.map((o) => o.role);
    if (withOctave) {
      offs.push(12);
      roles.push(b.role);
    }
    out.push({ offs, roles, bottomIv: mod12(b.iv), bottomRole: b.role, penalty, tag, sig: tag + ':' + b.role });
  }
}

function rhShapes(chord, detail, lhHasRoot, bassInRH = false) {
  const tones = rhTones(chord, detail, lhHasRoot, bassInRH);
  const shapes = [];
  rotations(tones, 0, 'close', shapes);
  if (tones.length === 4 || (bassInRH && tones.length === 5)) {
    const no5 = tones.filter((t) => !(t.role === '5' && t.opt));
    if (no5.length === tones.length - 1) rotations(no5, 0.9, 'no5', shapes);
    if (lhHasRoot) {
      const noR = tones.filter((t) => t.role !== 'R');
      if (noR.length === 3) rotations(noR, 0.8, 'rootless', shapes);
    }
  }
  if (tones.length <= 3) rotations(tones, 1.6, 'octave', shapes, true);
  if (bassInRH) {
    const biv = mod12(chord.bass - chord.root);
    return shapes.filter((sh) => sh.bottomIv === biv);
  }
  return shapes;
}

function lhPattern(chord, style) {
  const bassIsRoot = chord.bass === null;
  const hasFifth = chord.tones.some((t) => t.iv === 7);
  switch (style) {
    case 'none':
      return [];
    case 'single':
      return [0];
    case 'fifth':
      return bassIsRoot && hasFifth ? [0, 7] : [0, 12];
    case 'fifth8':
      return bassIsRoot && hasFifth ? [0, 7, 12] : [0, 12];
    case 'octave':
    default:
      return [0, 12];
  }
}

// ---------------------------------------------------------------- costs

function rhStatic(notes, shape, P) {
  const lo = notes[0];
  const hi = notes[notes.length - 1];
  const dev = (lo + hi) / 2 - P.rhTarget;
  let c = 0.05 * P.regScale * dev * dev;
  if (lo < 52) c += (52 - lo) * 0.5; // close voicings get muddy low down
  if (hi > 84) c += (hi - 84) * 0.4;
  for (let i = 1; i < notes.length; i++) {
    const d = notes[i] - notes[i - 1];
    if (d === 1) c += 0.7;
    else if (d === 2) c += 0.12;
  }
  return c + shape.penalty;
}

function lhStatic(notes, P) {
  if (!notes.length) return 0;
  const dev = notes[0] - P.lhTarget;
  let c = 0.03 * P.regScale * dev * dev;
  if (notes[0] < 31) c += (31 - notes[0]) * 0.8;
  if (notes.length > 1 && notes[1] - notes[0] < 12 && notes[0] < 36) c += 1; // low fifths rumble
  return c;
}

function gapCost(rh, lh) {
  if (!lh.length || !rh.length) return 0;
  const gap = rh[0] - lh[lh.length - 1];
  if (gap <= 0) return Infinity;
  return gap < 4 ? (4 - gap) * 0.9 : 0;
}

export function dtw(a, b) {
  const n = a.length;
  const m = b.length;
  if (!n || !m) return 0;
  const W = m + 1;
  const D = new Float64Array((n + 1) * W).fill(Infinity);
  D[0] = 0;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const c = Math.abs(a[i - 1] - b[j - 1]);
      D[i * W + j] = c + Math.min(D[(i - 1) * W + j], D[i * W + j - 1], D[(i - 1) * W + j - 1]);
    }
  }
  return D[n * W + m];
}

const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

function rhTrans(a, b) {
  if (!a.length || !b.length) return 0;
  return dtw(a, b) + 0.3 * Math.abs(mean(a) - mean(b)) + (a.length !== b.length ? 0.4 : 0);
}

function lhTrans(a, b) {
  if (!a.length || !b.length) return 0;
  const m = Math.abs(a[0] - b[0]);
  return 0.35 * m + (m > 7 ? 0.25 * (m - 7) : 0) + (a.length !== b.length ? 0.3 : 0);
}

/** Semitones the fingers travel from voicing a to voicing b (for display). */
export function movement(a, b) {
  return dtw(a, b);
}

// ---------------------------------------------------------------- candidates

function rhCandidates(chord, P, style) {
  const out = [];
  const root = chord.root;
  const lo = P.rhTarget - 19;
  const hi = P.rhTarget + 15;
  const { lhHasRoot, bassInRH } = handRoles(chord, style);
  for (const shape of rhShapes(chord, P.detail, lhHasRoot, bassInRH)) {
    const pc = mod12(root + shape.bottomIv);
    for (let bottom = pc; bottom <= 100; bottom += 12) {
      if (bottom < lo || bottom > hi) continue;
      const notes = shape.offs.map((o) => bottom + o);
      out.push({ notes, shape, cost: rhStatic(notes, shape, P) });
    }
  }
  return out;
}

function lhCandidates(chord, P, style) {
  const pattern = lhPattern(chord, style);
  if (!pattern.length) return [{ notes: [], style, cost: 0 }];
  const bassPc = chord.bass === null ? chord.root : chord.bass;
  const out = [];
  const lo = P.lhTarget - 14;
  const hi = P.lhTarget + 13;
  for (let b = bassPc; b <= 72; b += 12) {
    if (b < lo || b > hi) continue;
    const notes = pattern.map((o) => b + o);
    out.push({ notes, style, cost: lhStatic(notes, P) });
  }
  return out;
}

let setCounter = 0;

function buildSet(chord, P, pin) {
  // a register change from some point in the song on ("move the rest down an octave")
  if (pin.reg && (pin.reg.rh || pin.reg.lh)) {
    P = { ...P, rhTarget: P.rhTarget + (pin.reg.rh || 0), lhTarget: P.lhTarget + (pin.reg.lh || 0) };
  }
  const style = pin.lhStyle || P.lhStyle;
  const { lhHasRoot, bassInRH } = handRoles(chord, style);
  // an edited right hand only stands if the chord stays complete with the current left hand
  let pinRh = pin.rh;
  if (pinRh && !lhHasRoot && !pinRh.some((m) => mod12(m) === chord.root)) pinRh = null;
  if (pinRh && bassInRH && mod12(Math.min(...pinRh)) !== chord.bass) pinRh = null;
  let rhs = pinRh
    ? [{ notes: pinRh, shape: pin.rhShape || { penalty: 0, tag: 'pinned', sig: 'pinned', bottomRole: '' }, cost: 0 }]
    : rhCandidates(chord, P, style);
  let lhs = pin.lh ? [{ notes: pin.lh, style: pin.lhStyle || 'pinned', cost: 0 }] : lhCandidates(chord, P, style);
  const cands = [];
  const tryBuild = (lhList) => {
    for (const r of rhs) {
      for (const l of lhList) {
        const g = gapCost(r.notes, l.notes);
        if (g === Infinity) continue;
        cands.push({ rh: r.notes, lh: l.notes, shape: r.shape, lhStyle: l.style, cost: r.cost + l.cost + g });
      }
    }
  };
  tryBuild(lhs);
  if (!cands.length && !pin.lh) {
    // pinned right hand sits very low: let the left hand go wherever it fits
    const wide = { ...P, lhTarget: P.lhTarget - 12 };
    tryBuild(lhCandidates(chord, wide, style));
  }
  if (!cands.length) {
    // give up on the gap rule rather than producing nothing
    for (const r of rhs) for (const l of lhs) cands.push({ rh: r.notes, lh: l.notes, shape: r.shape, lhStyle: l.style, cost: r.cost + l.cost + 8 });
  }
  return { id: ++setCounter, cands };
}

// ---------------------------------------------------------------- solver

/**
 * events: [{ name, chord }] (chord already transposed; null for N.C.)
 * pins:   (i) => { rh?, lh?, lhStyle? } | null
 */
export function solve(events, opts = {}, pins = () => null) {
  const P = params(opts);
  const setCache = new Map();
  const transCache = new Map();
  const breaks = new Set(); // chords where the register deliberately jumps: no movement cost into them
  const sets = events.map((ev, i) => {
    if (!ev.chord) return null;
    const pin = pins(i) || {};
    if (pin.regBreak) breaks.add(i);
    const key =
      ev.name + '|' + (pin.rh ? pin.rh.join(',') : '') + '|' + (pin.lh ? pin.lh.join(',') : '') + '|' + (pin.lhStyle || '') +
      '|' + (pin.reg ? `${pin.reg.rh || 0},${pin.reg.lh || 0}` : '');
    let set = setCache.get(key);
    if (!set) {
      set = buildSet(ev.chord, P, pin);
      setCache.set(key, set);
    }
    return set;
  });

  const trans = (A, B) => {
    const key = A.id + '>' + B.id;
    let t = transCache.get(key);
    if (t) return t;
    t = new Float64Array(A.cands.length * B.cands.length);
    for (let a = 0; a < A.cands.length; a++) {
      const ca = A.cands[a];
      for (let b = 0; b < B.cands.length; b++) {
        const cb = B.cands[b];
        t[a * B.cands.length + b] = P.moveScale * (rhTrans(ca.rh, cb.rh) + lhTrans(ca.lh, cb.lh));
      }
    }
    transCache.set(key, t);
    return t;
  };

  // Viterbi over chord events (N.C. events are transparent)
  const idx = [];
  sets.forEach((s, i) => s && idx.push(i));
  const result = new Array(events.length).fill(null);
  if (!idx.length) return { result, P };

  const back = [];
  let prevSet = sets[idx[0]];
  let score = Float64Array.from(prevSet.cands, (c) => c.cost);
  back.push(null);
  for (let k = 1; k < idx.length; k++) {
    const S = sets[idx[k]];
    const T = trans(prevSet, S);
    const free = breaks.has(idx[k]);
    const nB = S.cands.length;
    const next = new Float64Array(nB);
    const bp = new Int32Array(nB);
    for (let b = 0; b < nB; b++) {
      let best = Infinity;
      let arg = 0;
      for (let a = 0; a < score.length; a++) {
        const v = score[a] + (free ? 0 : T[a * nB + b]);
        if (v < best) {
          best = v;
          arg = a;
        }
      }
      next[b] = best + S.cands[b].cost;
      bp[b] = arg;
    }
    back.push(bp);
    score = next;
    prevSet = S;
  }
  let arg = 0;
  for (let b = 1; b < score.length; b++) if (score[b] < score[arg]) arg = b;
  for (let k = idx.length - 1; k >= 0; k--) {
    const c = sets[idx[k]].cands[arg];
    result[idx[k]] = decorate(c);
    if (k > 0) arg = back[k][arg];
  }
  return { result, P };
}

function decorate(c) {
  return {
    rh: c.rh,
    lh: c.lh,
    shape: c.shape,
    lhStyle: c.lhStyle,
    fingersR: fingerRH(c.rh),
    fingersL: fingerLH(c.lh),
  };
}

// ---------------------------------------------------------------- editor helpers

const neighbour = (solution, i, dir) => {
  for (let k = i + dir; k >= 0 && k < solution.length; k += dir) if (solution[k]) return solution[k];
  return null;
};

/**
 * Right-hand alternatives for event i given its neighbours in the current
 * solution: one entry per shape (inversion / variant) at its best octave.
 */
export function rhAlternatives(chord, opts, solution, i, lhStyle) {
  const P = params(opts);
  const style = lhStyle || P.lhStyle;
  const prev = neighbour(solution, i, -1);
  const next = neighbour(solution, i, 1);
  const cur = solution[i];
  const lh = cur ? cur.lh : [];
  const scored = rhCandidates(chord, P, style).map((c) => {
    const g = gapCost(c.notes, lh);
    const ctx =
      c.cost +
      (g === Infinity ? 6 : g) +
      (prev ? P.moveScale * rhTrans(prev.rh, c.notes) : 0) +
      (next ? P.moveScale * rhTrans(c.notes, next.rh) : 0);
    return { ...c, ctx, move: prev ? Math.round(dtw(prev.rh, c.notes)) : null };
  });
  const bySig = new Map();
  for (const c of scored) {
    const best = bySig.get(c.shape.sig);
    if (!best || c.ctx < best.ctx) bySig.set(c.shape.sig, c);
  }
  const list = [...bySig.values()].sort((a, b) => a.ctx - b.ctx);
  return { list, all: scored, prev };
}

/** All right-hand positions (close shapes + the current variant) sorted low→high, for swiping. */
export function rhLadder(chord, opts, current, lhStyle) {
  const P = params({ ...opts, rhShift: 0 });
  const style = lhStyle || P.lhStyle;
  const { lhHasRoot, bassInRH } = handRoles(chord, style);
  const tag = current && current.shape ? current.shape.tag : 'close';
  const all = [];
  for (const shape of rhShapes(chord, P.detail, lhHasRoot, bassInRH)) {
    if (shape.tag !== 'close' && shape.tag !== tag) continue;
    const pc = mod12(chord.root + shape.bottomIv);
    for (let b = pc; b <= 96; b += 12) {
      if (b < 40 || b > 88) continue;
      all.push({ notes: shape.offs.map((o) => b + o), shape });
    }
  }
  all.sort((a, b) => mean(a.notes) - mean(b.notes) || a.notes[0] - b.notes[0]);
  return all;
}

/** Left-hand options for each style at its best octave. */
export function lhAlternatives(chord, opts, solution, i) {
  const P = params(opts);
  const prev = neighbour(solution, i, -1);
  const cur = solution[i];
  return LH_STYLES.map((s) => {
    const cands = lhCandidates(chord, P, s.id);
    let best = null;
    for (const c of cands) {
      const g = cur ? gapCost(cur.rh, c.notes) : 0;
      const ctx = c.cost + (g === Infinity ? 6 : g) + (prev ? P.moveScale * lhTrans(prev.lh, c.notes) : 0);
      if (!best || ctx < best.ctx) best = { ...c, ctx };
    }
    return { style: s, best };
  });
}

const TONE_NAME = {
  R: 'root', 3: '3rd', b3: '3rd', 2: '2nd', 4: '4th', 5: '5th', b5: '♭5th', '#5': '♯5th', 6: '6th',
  7: '7th', maj7: '7th', bb7: '7th', 9: '9th', b9: '♭9th', '#9': '♯9th', 11: '11th', '#11': '♯11th',
  13: '13th', b13: '♭13th', bass: 'bass note',
};
const cap = (t) => t[0].toUpperCase() + t.slice(1);

function inversion(role, short) {
  if (role === 'R') return short ? 'Root' : 'Root position';
  if (THIRDS.includes(role)) return short ? '1st inv' : '1st inversion';
  if (['5', 'b5', '#5'].includes(role)) return short ? '2nd inv' : '2nd inversion';
  if (['7', 'maj7', 'bb7', '6'].includes(role)) return short ? '3rd inv' : '3rd inversion';
  const t = cap(TONE_NAME[role] || role);
  return short ? `${t} low` : `${t} at the bottom`;
}

/** Long description of a right-hand shape (toasts). */
export function shapeLabel(shape) {
  if (!shape || shape.tag === 'pinned') return 'Custom';
  const low = TONE_NAME[shape.bottomRole] || shape.bottomRole;
  if (shape.tag === 'rootless') return `Root in left hand, ${low} at the bottom`;
  const inv = inversion(shape.bottomRole, false);
  if (shape.tag === 'no5') return inv + ', no 5th';
  if (shape.tag === 'octave') return inv + ' + octave';
  return inv;
}

/** Short label for pills and editor cards. */
export function shapeShort(shape) {
  if (!shape || shape.tag === 'pinned') return 'Custom';
  if (shape.tag === 'rootless') return 'Root in left hand';
  const inv = inversion(shape.bottomRole, true);
  if (shape.tag === 'no5') return inv + ' · no 5th';
  if (shape.tag === 'octave') return inv + ' · 8ve';
  return inv;
}

// ---------------------------------------------------------------- fingering

function fingerAsc(notes) {
  // Right-hand style fingering for ascending notes (thumb on the lowest).
  const n = notes.length;
  if (n === 0) return [];
  if (n === 1) return [1];
  const g = notes.slice(1).map((x, k) => x - notes[k]);
  if (n === 2) {
    const d = g[0];
    return [1, d >= 7 ? 5 : d >= 5 ? 4 : d >= 3 ? 3 : 2];
  }
  if (n === 3) {
    if (notes[2] - notes[0] <= 4) return [1, 2, 3];
    if (notes[2] - notes[0] >= 12) return [1, g[0] <= 5 ? 2 : 3, 5];
    return [1, g[1] >= 5 && g[0] <= 5 ? 2 : 3, 5];
  }
  if (n === 4) {
    const span = notes[3] - notes[0];
    if (span <= 6) return [1, 2, 3, 4];
    // put the finger "skip" where the widest gap is
    const w = g.indexOf(Math.max(...g));
    return w === 0 ? [1, 3, 4, 5] : w === 1 ? [1, 2, 4, 5] : [1, 2, 3, 5];
  }
  return notes.map((_, k) => Math.min(5, k + 1));
}

export function fingerRH(notes) {
  return fingerAsc(notes);
}

export function fingerLH(notes) {
  // Mirror: the left thumb is on the highest note.
  if (!notes.length) return [];
  const top = notes[notes.length - 1];
  const mirrored = notes.map((x) => top - x).reverse();
  return fingerAsc(mirrored).reverse();
}
