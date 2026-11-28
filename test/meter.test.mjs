// Time signature and tempo: read from Ultimate Guitar strumming data and song text.
import assert from 'node:assert/strict';
import { detectTiming, timingFromText, meterOf, meterFromBeats } from '../js/meter.js';

const strum = (den, tri, n, bpm = 100) => [{ bpm, denuminator: den, is_triplet: tri, measures: new Array(n).fill({ measure: 1 }) }];

// "If I Ain't Got You": triplet eighths in groups of three, 18 slots, 118 bpm
assert.deepEqual(detectTiming({ strummings: strum(8, 1, 18, 118) }), { meter: '6/8', bpm: 118, from: 'strumming' });
assert.equal(detectTiming({ strummings: strum(8, 1, 12) }).meter, '12/8');
assert.equal(detectTiming({ strummings: strum(8, 1, 9) }).meter, '9/8');
assert.equal(detectTiming({ strummings: strum(16, 1, 24) }).meter, '12/8');
assert.equal(detectTiming({ strummings: strum(8, 0, 8) }).meter, '4/4');
assert.equal(detectTiming({ strummings: strum(16, 0, 16) }).meter, '4/4');
assert.equal(detectTiming({ strummings: strum(8, 0, 6) }).meter, '3/4');
assert.equal(detectTiming({ strummings: strum(16, 0, 12) }).meter, '3/4');
// the bookmarklet's compact form
assert.equal(detectTiming({ strummings: [{ bpm: 90, den: 8, tri: 1, n: 12 }] }).meter, '12/8');
// tempo out of range is ignored
assert.equal(detectTiming({ strummings: strum(8, 0, 8, 900) }).bpm, null);
// nothing to go on
assert.equal(detectTiming({ strummings: [], content: '[C]la la' }), null);

// written in the text: ChordPro and plain lines; text wins over strumming
assert.deepEqual(timingFromText('{time: 3/4}\n{tempo: 96}'), { meter: '3/4', bpm: 96, from: 'text' });
assert.deepEqual(timingFromText('Time signature: 12/8\nTempo: 72 bpm'), { meter: '12/8', bpm: 72, from: 'text' });
assert.equal(timingFromText('Capo 2\n[C]some words 4/4 of a song'), null);
assert.equal(detectTiming({ strummings: strum(8, 1, 18, 118), content: '{time: 3/4}' }).meter, '3/4');

// counted beats and ticks per beat
assert.deepEqual(meterOf('6/8'), { beats: 6, group: 3 });
assert.deepEqual(meterOf('3/4'), { beats: 3, group: 3 });
assert.deepEqual(meterOf('nonsense'), { beats: 4, group: 4 });
assert.equal(meterFromBeats(3), '3/4');
assert.equal(meterFromBeats(6), '6/8');

// new songs take the detected meter; old saves get one from their beats per bar
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const { newSong, loadSongs } = await import('../js/store.js');
const s = newSong({ title: 'X', content: '[C]la', timing: { meter: '6/8', bpm: 118, from: 'strumming' } });
assert.equal(s.prefs.meter, '6/8');
assert.equal(s.prefs.beatsPerBar, 6);
assert.equal(s.prefs.beatsPerChord, 6);
assert.equal(s.prefs.bpm, 118);
assert.equal(newSong({ title: 'Y', content: '{time: 3/4}\n[C]la' }).prefs.meter, '3/4');
assert.equal(newSong({ title: 'Z', content: '[C]la' }).prefs.meter, '4/4');
globalThis.localStorage.getItem = (k) => (k === 'legato.songs.v1' ? JSON.stringify([{ id: 'o', title: 'Old', content: '', prefs: { beatsPerBar: 3 } }]) : null);
const old = loadSongs()[0];
assert.equal(old.prefs.meter, '3/4');
assert.equal(old.prefs.beatsPerBar, 3);
console.log('meter tests passed');
