// Saving: a tab only writes the songs it changed, so another tab's edits survive.
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};
const { loadSongs, storeSongs, storeMeta, newSong } = await import('../js/store.js');

const a = newSong({ title: 'A', content: '[C]la', id: 'a' });
const b = newSong({ title: 'B', content: '[G]la', id: 'b' });
storeSongs([a, b]);
storeMeta([a, b]);

// tab 1 and tab 2 both load
const tab1 = loadSongs();
const tab2 = loadSongs();
assert.equal(tab1.length, 2);

// tab 2 edits song B
const b2 = tab2.find((s) => s.id === 'b');
b2.edits.inst[0] = { rh: [55, 59, 62] };
b2.rev += 1;
storeSongs([b2]);

// tab 1, still holding the old copy, edits song A and moves around in B
const a1 = tab1.find((s) => s.id === 'a');
a1.edits.byName.C = { rh: [60, 64, 67] };
storeSongs([a1]);
tab1.find((s) => s.id === 'b').pos = 3;
storeMeta([tab1.find((s) => s.id === 'b')]);

const now = loadSongs();
assert.deepEqual(now.find((s) => s.id === 'b').edits.inst[0], { rh: [55, 59, 62] }, "tab 2's edit survives tab 1's save");
assert.deepEqual(now.find((s) => s.id === 'a').edits.byName.C, { rh: [60, 64, 67] }, "tab 1's edit is saved");
assert.equal(now.find((s) => s.id === 'b').pos, 3, 'position is kept apart from the edits');

// position is not written into the song record, so moving never rewrites edits
assert.equal(JSON.parse(localStorage.getItem('legato.songs.v1'))[1].pos, undefined);

// deleting in one tab
storeSongs([], ['a']);
storeMeta([], ['a']);
assert.deepEqual(
  loadSongs().map((s) => s.id),
  ['b'],
);

// older saves (everything in one record, position inside) still load
localStorage.setItem('legato.songs.v1', JSON.stringify([{ id: 'old', title: 'Old', content: '', pos: 7, opened: 5, edits: { inst: { 2: { rh: [60] } } } }]));
localStorage.removeItem('legato.meta.v1');
const old = loadSongs()[0];
assert.equal(old.pos, 7);
assert.deepEqual(old.edits.inst[2], { rh: [60] });
assert.deepEqual(old.edits.byName, {});
console.log('store tests passed');
