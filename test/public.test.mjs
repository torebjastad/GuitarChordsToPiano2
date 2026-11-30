// Public library: grouping versions of one song, spotting identical arrangements,
// and laying an arrangement over a tab that may have changed.
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
const { songKey, tabIdOf, fingerprint, fitEdits, groupBySong, arrangementOf } = await import('../js/public.js');
const { newSong } = await import('../js/store.js');

// the same song, however it is written
const k = songKey('Alicia Keys', "If I Ain't Got You");
for (const [a, t] of [
  ['alicia keys', 'If I Aint Got You'],
  ['Alicia Keys', 'If I Ain’t Got You (Live)'],
  ['ALICIA KEYS', 'If I Aint Got You [Acoustic]'],
]) assert.equal(songKey(a, t), k, `${a} – ${t}`);
assert.equal(songKey('The Beatles', 'Let It Be'), songKey('Beatles', 'Let it be'));
assert.equal(songKey('Coldplay feat. Someone', 'Yellow'), songKey('Coldplay', 'Yellow'));
assert.equal(songKey('Beyoncé', 'Halo'), songKey('Beyonce', 'Halo'));
assert.notEqual(songKey('Coldplay', 'Yellow'), songKey('Coldplay', 'Fix You'));

assert.equal(tabIdOf('https://tabs.ultimate-guitar.com/tab/coldplay/the-scientist-chords-42050'), '42050');
assert.equal(tabIdOf('https://tabs.ultimate-guitar.com/tab/x/y-chords-1674295?foo=1'), '1674295');

// identical arrangements hash the same; any change in settings or edits changes it
const base = { url: 'https://tabs.ultimate-guitar.com/tab/a/b-chords-111683', prefs: { transpose: 0, bpm: 118, meter: '6/8', voicing: { detail: 'full', lhStyle: 'octave' } }, edits: { inst: { 3: { rh: [60, 64, 67] } }, byName: {}, dur: {} } };
const reordered = { url: base.url, edits: { dur: {}, byName: {}, inst: { 3: { rh: [60, 64, 67] } } }, prefs: { voicing: { lhStyle: 'octave', detail: 'full' }, meter: '6/8', bpm: 118, transpose: 0, mode: 'auto' } };
assert.equal(await fingerprint(base), await fingerprint(reordered), 'key order and practice mode do not matter');
assert.notEqual(await fingerprint(base), await fingerprint({ ...base, prefs: { ...base.prefs, transpose: 2 } }));
assert.notEqual(await fingerprint(base), await fingerprint({ ...base, edits: { ...base.edits, inst: { 3: { rh: [64, 67, 72] } } } }));
assert.notEqual(await fingerprint(base), await fingerprint({ ...base, url: 'https://tabs.ultimate-guitar.com/tab/a/b-chords-999999' }));
assert.equal(arrangementOf(base).prefs.mode, undefined, 'practice mode is personal');

// an arrangement over the tab as it is now
const arr = { chords: ['C', 'G', 'Am', 'F'], edits: { inst: { 1: { rh: [55, 59, 62] }, 3: { rh: [57, 60, 65] } }, byName: { Am: { lhStyle: 'fifth' } }, dur: { 2: 8 }, reg: { 2: { rh: -12 } } } };
let fit = fitEdits(arr, '[C]a [G]b [Am]c [F]d');
assert.equal(fit.changed, false);
assert.deepEqual(fit.edits, arr.edits);
fit = fitEdits(arr, '[C]a [G]b [Em]c [F]d [C]e');
assert.equal(fit.changed, true);
assert.deepEqual(Object.keys(fit.edits.inst), ['1', '3'], 'chords still in place keep their edits');
assert.deepEqual(fit.edits.dur, {}, 'the changed chord loses its length edit');
assert.deepEqual(fit.edits.byName, arr.edits.byName, 'edits by chord name carry over');
assert.deepEqual(fit.edits.reg, {}, 'register changes are dropped when the tab changed');
fit = fitEdits(arr, '[D]a [G]b [Am]c [Bb]d');
assert.equal(fit.dropped, 1);

// versions grouped per song, and how many different tabs they use
const groups = groupBySong([
  { id: 1, song_key: k, title: 'If I Aint Got You', artist: 'Alicia Keys', tab_id: '111683' },
  { id: 2, song_key: k, title: "If I Ain't Got You", artist: 'Alicia Keys', tab_id: '222' },
  { id: 3, song_key: songKey('Coldplay', 'Yellow'), title: 'Yellow', artist: 'Coldplay', tab_id: '5' },
  { id: 4, song_key: k, title: 'If I Aint Got You', artist: 'Alicia Keys', tab_id: '111683' },
]);
assert.equal(groups.length, 2);
assert.equal(groups[0].versions.length, 3);
assert.equal(groups[0].tabs.size, 2);

// a fresh song's arrangement has empty edits in every slot
assert.deepEqual(arrangementOf(newSong({ title: 'x', content: '[C]la' })).edits, { inst: {}, byName: {}, dur: {}, reg: {} });
console.log('public library tests passed');
