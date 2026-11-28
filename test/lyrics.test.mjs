import assert from 'node:assert/strict';
import { tokensForLine, syllableLength } from '../js/lyrics.js';

const syl = (w) => w.slice(0, syllableLength(w));
assert.equal(syl('river light'), 'ri');
assert.equal(syl('Morning'), 'Mor');
assert.equal(syl('light'), 'light');
assert.equal(syl('time'), 'time');
assert.equal(syl('side the'), 'side');
assert.equal(syl('beautiful'), 'beau');
assert.equal(syl('"Hello'), '"Hel');

const show = (lyric, chords) =>
  tokensForLine(lyric, chords.map(([name, pos], ev) => ({ name, pos, ev })))
    .map((t) => (t.chord ? `[${t.chord.name}]` : '') + t.text + (t.join ? '~' : ''))
    .join('|');

// chord inside a word splits it, but the halves are joined (never wrap apart)
assert.equal(show('waits beside the window', [['Am', 0], ['F', 8]]), '[Am]waits |be~|[F]side |the |window');
// chord on a space snaps to the next word
assert.equal(show('Hold on   now', [['C', 0], ['G', 7]]), '[C]Hold |on   |[G]now');
// chords past the end of the lyric trail after it
assert.equal(show('go', [['C', 0], ['Cmaj7', 6], ['G', 9]]), '[C]go|[Cmaj7]|[G]');
// lyric text before the first chord is kept
assert.equal(show('Oh, hold on', [['D', 4]]), 'Oh, |[D]hold |on');
console.log('lyrics tests passed');
