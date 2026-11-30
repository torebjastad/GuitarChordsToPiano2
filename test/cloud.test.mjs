// Sync decisions: per song, the newer revision wins; deletions spread.
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};
const { planSync } = await import('../js/cloud.js');
const { storeSongs, loadDeleted, newSong } = await import('../js/store.js');

const sort = (p) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, [...v].sort()]));

// first sign-in on a device with songs, empty cloud: upload everything
assert.deepEqual(planSync([{ id: 'a', rev: 5 }, { id: 'b', rev: 7 }], {}, []), { pull: [], push: ['a', 'b'], pushDelete: [], drop: [] });

// second device, empty: download everything that isn't deleted
assert.deepEqual(
  planSync([], {}, [{ id: 'a', rev: 5, deleted: false }, { id: 'x', rev: 3, deleted: true }]),
  { pull: ['a'], push: [], pushDelete: [], drop: [] },
);

// edits to different songs on two devices both survive; same rev: nothing to do
assert.deepEqual(
  sort(planSync([{ id: 'a', rev: 9 }, { id: 'b', rev: 4 }, { id: 'c', rev: 2 }], {}, [
    { id: 'a', rev: 5, deleted: false },
    { id: 'b', rev: 8, deleted: false },
    { id: 'c', rev: 2, deleted: false },
  ])),
  { pull: ['b'], push: ['a'], pushDelete: [], drop: [] },
);

// deleted elsewhere after our last change: delete here; edited here after: keep and re-upload
assert.deepEqual(planSync([{ id: 'a', rev: 5 }], {}, [{ id: 'a', rev: 6, deleted: true }]).drop, ['a']);
assert.deepEqual(planSync([{ id: 'a', rev: 9 }], {}, [{ id: 'a', rev: 6, deleted: true }]).push, ['a']);

// deleted here: tell the cloud, unless someone edited it after we deleted it
assert.deepEqual(planSync([], { a: 10 }, [{ id: 'a', rev: 5, deleted: false }]).pushDelete, ['a']);
assert.deepEqual(planSync([], { a: 10 }, [{ id: 'a', rev: 12, deleted: false }]).pull, ['a']);
assert.deepEqual(planSync([], { a: 10 }, [{ id: 'a', rev: 10, deleted: true }]), { pull: [], push: [], pushDelete: [], drop: [] });

// deleting a song records when, and saving it again clears that
const s = newSong({ title: 'T', content: '[C]la', id: 't1' });
storeSongs([s]);
storeSongs([], ['t1']);
assert.ok(loadDeleted().t1 > s.rev);
storeSongs([s]);
assert.equal(loadDeleted().t1, undefined);
console.log('cloud sync tests passed');
