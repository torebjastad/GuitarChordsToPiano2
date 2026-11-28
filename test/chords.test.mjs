// Chord correctness: every symbol must parse to the right notes, and every
// voicing the engine can produce must sound exactly that chord.
import assert from 'node:assert/strict';
import { parseChord, pitchClass, mod12 } from '../js/music.js';
import { solve, rhAlternatives, rhLadder, LH_STYLES } from '../js/voicing.js';

const pcs = (names) => new Set(names.split(' ').map((n) => pitchClass(n)));
const chordPcs = (c) => new Set(c.tones.map((t) => mod12(c.root + t.iv)));
const same = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));
const show = (s) => [...s].sort((x, y) => x - y).join(',');

// symbol -> expected notes (bass after "/" when it is not a chord tone)
const EXPECT = {
  C: 'C E G',
  Cm: 'C Eb G',
  Cmin: 'C Eb G',
  'C-': 'C Eb G',
  CM: 'C E G',
  Cmaj: 'C E G',
  C7: 'C E G Bb',
  Cmaj7: 'C E G B',
  CM7: 'C E G B',
  'CΔ7': 'C E G B',
  Cm7: 'C Eb G Bb',
  Cmi7: 'C Eb G Bb',
  'C-7': 'C Eb G Bb',
  'Cm(maj7)': 'C Eb G B',
  CmMaj7: 'C Eb G B',
  Cdim: 'C Eb Gb',
  'C°': 'C Eb Gb',
  Cdim7: 'C Eb Gb A',
  'C°7': 'C Eb Gb A',
  Cm7b5: 'C Eb Gb Bb',
  'Cø7': 'C Eb Gb Bb',
  Caug: 'C E G#',
  'C+': 'C E G#',
  'C7#5': 'C E G# Bb',
  'C7+5': 'C E G# Bb',
  'C+7': 'C E G# Bb',
  Caug7: 'C E G# Bb',
  C7b5: 'C E Gb Bb',
  Csus2: 'C D G',
  Csus4: 'C F G',
  Csus: 'C F G',
  C7sus4: 'C F G Bb',
  C7sus2: 'C D G Bb',
  C9sus4: 'C F G Bb D',
  C6: 'C E G A',
  Cm6: 'C Eb G A',
  'C6/9': 'C E G A D',
  C69: 'C E G A D',
  C9: 'C E G Bb D',
  Cm9: 'C Eb G Bb D',
  Cmaj9: 'C E G B D',
  C11: 'C G Bb D F',
  Cm11: 'C Eb G Bb D F',
  C13: 'C E G Bb D A',
  Cmaj13: 'C E G B D A',
  Cadd9: 'C D E G',
  'C(add9)': 'C D E G',
  Cadd2: 'C D E G',
  C2: 'C D E G',
  Cmadd9: 'C D Eb G',
  'Cm(add9)': 'C D Eb G',
  Cadd11: 'C E F G',
  C7b9: 'C E G Bb Db',
  'C7(b9)': 'C E G Bb Db',
  'C7#9': 'C E G Bb D#',
  'C7#11': 'C E G Bb F#',
  C7b13: 'C E G Bb Ab',
  'Cmaj7#11': 'C E G B F#',
  C5: 'C G',
  Am11: 'A C E G B D',
  Bbm6: 'Bb Db F G',
  Eb9: 'Eb G Bb Db F',
  'F#7b5': 'F# A# C E',
  Amadd9: 'A B C E',
  Bb7sus4: 'Bb Eb F Ab',
  'B+': 'B D# G',
  'B7+5': 'B D# G A',
  'G#dim7': 'G# B D F',
  'C#m7b5': 'C# E G B',
  'B♭maj7': 'Bb D F A',
  'F♯m': 'F# A C#',
  Hm7: 'B D F# A',
  H7: 'B D# F# A',
};
const SLASH = {
  'C/E': ['C E G', 'E'],
  'C/Bb': ['C E G', 'Bb'],
  'D/F#': ['D F# A', 'F#'],
  'C/D': ['C E G', 'D'],
  'D5/C': ['D A', 'C'],
  'Fm9/Bb': ['F Ab C Eb G', 'Bb'],
  'Gmaj7/A': ['G B D F#', 'A'],
  'C#7/E#': ['C# F G# B', 'F'],
  'Am7/G': ['A C E G', 'G'],
};

let n = 0;
for (const [sym, notes] of Object.entries(EXPECT)) {
  const c = parseChord(sym, { strict: true });
  assert.ok(c, `${sym} should parse`);
  assert.ok(same(chordPcs(c), pcs(notes)), `${sym}: got ${show(chordPcs(c))}, want ${show(pcs(notes))} (${notes})`);
  assert.equal(c.bass, null, `${sym} has no bass`);
  n++;
}
for (const [sym, [notes, bass]] of Object.entries(SLASH)) {
  const c = parseChord(sym, { strict: true });
  assert.ok(c, `${sym} should parse`);
  assert.ok(same(chordPcs(c), pcs(notes)), `${sym}: got ${show(chordPcs(c))}`);
  assert.equal(c.bass, pitchClass(bass), `${sym} bass`);
  n++;
}
for (const bad of ['Hello', 'Go', 'Be', 'Dad', 'Am I', 'Car', 'Ace']) assert.equal(parseChord(bad, { strict: true }), null, `${bad} is not a chord`);
assert.equal(parseChord('N.C.'), null);

// ---- every voicing must sound the written chord
function checkVoicing(sym, c, v, style, detail, where) {
  const sound = new Set([...v.lh, ...v.rh].map(mod12));
  const allowed = chordPcs(c);
  if (c.bass !== null) allowed.add(c.bass);
  for (const p of sound) assert.ok(allowed.has(p), `${sym} [${style}/${detail}] ${where}: wrong note pc ${p} in L${v.lh} R${v.rh}`);
  assert.ok(sound.has(c.root), `${sym} [${style}/${detail}] ${where}: root missing (L${v.lh} R${v.rh})`);
  if (detail === 'full') {
    // every non-optional tone must sound; only a plain 5th (or a 9th marked optional) may be left out
    for (const t of c.tones) {
      if (t.role === 'R' || t.opt || (t.role === '5' && !c.power)) continue;
      assert.ok(sound.has(mod12(c.root + t.iv)), `${sym} [${style}] ${where}: ${t.role} missing (L${v.lh} R${v.rh})`);
    }
  } else {
    const third = c.tones.find((t) => ['3', 'b3', '2', '4'].includes(t.role));
    if (third) assert.ok(sound.has(mod12(c.root + third.iv)), `${sym} simple: 3rd missing`);
  }
  if (c.bass !== null) {
    const lowest = Math.min(...v.lh, ...v.rh);
    assert.equal(mod12(lowest), c.bass, `${sym} [${style}] ${where}: bass ${c.bass} is not the lowest note (L${v.lh} R${v.rh})`);
  }
  assert.ok(v.rh.length && v.rh[v.rh.length - 1] - v.rh[0] <= 14, `${sym}: right-hand span too wide (${v.rh})`);
  if (v.lh.length) assert.ok(v.lh[v.lh.length - 1] < v.rh[0], `${sym}: hands overlap`);
}

let checked = 0;
const syms = [...Object.keys(EXPECT), ...Object.keys(SLASH)];
for (const detail of ['full', 'simple']) {
  for (const { id: style } of LH_STYLES) {
    const opts = { detail, lhStyle: style };
    for (const sym of syms) {
      const c = parseChord(sym);
      // in context: between two common chords, so voice leading picks variants
      const evs = ['C', sym, 'G', sym].map((name) => ({ name, chord: parseChord(name) }));
      const { result } = solve(evs, opts);
      checkVoicing(sym, c, result[1], style, detail, 'solved');
      checkVoicing(sym, c, result[3], style, detail, 'solved');
      // everything the editor offers
      for (const alt of rhAlternatives(c, opts, result, 1, style).list) {
        checkVoicing(sym, c, { lh: result[1].lh.filter((m) => m < alt.notes[0]), rh: alt.notes }, style, detail, 'editor card');
      }
      for (const step of rhLadder(c, opts, result[1], style)) {
        if (result[1].lh.length && result[1].lh[result[1].lh.length - 1] >= step.notes[0]) continue;
        checkVoicing(sym, c, { lh: result[1].lh, rh: step.notes }, style, detail, 'drag position');
      }
      checked++;
    }
  }
}
console.log(`chord tests passed: ${n} symbols, ${checked} voicing checks`);
