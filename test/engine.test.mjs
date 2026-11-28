import { parseChord, noteLabel } from '../js/music.js';
import { solve, shapeShort } from '../js/voicing.js';

const show = (prog, opts = {}) => {
  const events = prog.split(/\s+/).map((name) => ({ name, chord: parseChord(name) }));
  const { result } = solve(events, opts);
  return events.map((e, i) => {
    const r = result[i];
    if (!r) return `${e.name}: -`;
    return `${e.name.padEnd(7)} L[${r.lh.map((m) => noteLabel(m)).join(' ')}] R[${r.rh.map((m) => noteLabel(m)).join(' ')}] ${shapeShort(r.shape)} f${r.fingersR.join('')} lf${r.fingersL.join('')}`;
  }).join('\n');
};

const names = ['C', 'Am7', 'F#m7b5', 'Cmaj7', 'G7sus4', 'Dsus2', 'Cadd9', 'C9', 'C13', 'C11', 'Bb/D', 'E7#9', 'Gdim7', 'Caug', 'C6/9', 'Dm(maj7)', 'A5', 'C/G', 'Ebm7', 'N.C.', 'Hello', 'Go', 'Am', 'A', 'Asus', 'C7b9'];
for (const n of names) {
  const c = parseChord(n, { strict: true });
  console.log(n.padEnd(9), c ? c.tones.map((t) => t.role + (t.opt ? '?' : '')).join(' ') + (c.bass !== null ? ' /' + c.bass : '') : 'null');
}
console.log('\n--- I V vi IV');
console.log(show('C G Am F C G Am F'));
console.log('\n--- Wonderwall-ish');
console.log(show('Em7 G Dsus4 A7sus4 Em7 G Dsus4 A7sus4 Cadd9 D Em7'));
console.log('\n--- jazz ii V I');
console.log(show('Dm7 G7 Cmaj7 A7 Dm9 G13 Cmaj9'));
console.log('\n--- circle descending, smooth=1');
console.log(show('C F Bb Eb Ab Db F# B E A D G C', { smooth: 1 }));
console.log('\n--- circle descending, smooth=0');
console.log(show('C F Bb Eb Ab Db F# B E A D G C', { smooth: 0 }));
console.log('\n--- slash bass line');
console.log(show('C G/B Am C/G F C/E Dm7 G'));
const t0 = performance.now();
const big = Array.from({ length: 400 }, (_, i) => ['C', 'G/B', 'Am7', 'Fmaj7', 'Dm7', 'G7sus4', 'Em', 'A7'][i % 8] + '');
solve(big.map((name) => ({ name, chord: parseChord(name) })));
console.log('\n400 events solved in', (performance.now() - t0).toFixed(1), 'ms');
