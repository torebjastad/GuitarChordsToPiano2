import assert from 'node:assert/strict';

// a tiny localStorage for Node
const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};
const h = await import('../js/search-history.js');
const R = (n) => Array.from({ length: n }, (_, i) => ({ title: 'Song ' + i, artist: 'A', version: 1, rating: 4, votes: n - i, url: 'u' + i }));

// typed-but-unused searches are not listed; results are still cached for the session
h.noteResults('elton', { results: R(3), more: true });
assert.deepEqual(h.recentSearches(), []);
assert.equal(h.cachedSearch('Elton').results.length, 3);

// a used search is listed with its results, newest first, case-insensitive
h.rememberSearch('elton');
h.rememberSearch('coldplay');
h.rememberSearch('Elton ');
assert.deepEqual(h.recentSearches().map((e) => e.q), ['Elton', 'coldplay']);
assert.equal(JSON.parse(mem.get('legato.searches.v1'))[0].results.length, 3);

// loading more updates the stored results
h.noteResults('elton', { results: R(7), page: 2, more: false });
const stored = JSON.parse(mem.get('legato.searches.v1'))[0];
assert.equal(stored.results.length, 7);
assert.equal(stored.page, 2);

// stale results are not reused, but the search stays in the list
assert.equal(h.cachedSearch('elton', Date.now() + h.FRESH_MS + 1), null);

// too-short queries are ignored; the list is capped and only the newest keep results
h.rememberSearch('ab');
for (let i = 0; i < 12; i++) {
  h.noteResults('query ' + i, { results: R(2) });
  h.rememberSearch('query ' + i);
}
const all = JSON.parse(mem.get('legato.searches.v1'));
assert.equal(all.length, 10);
assert.equal(all[0].q, 'query 11');
assert.equal(all.filter((e) => e.results).length, 6);

// forget one, then clear all
h.forgetSearch('query 11');
assert.equal(h.recentSearches()[0].q, 'query 10');
h.clearSearches();
assert.deepEqual(h.recentSearches(), []);
assert.equal(h.cachedSearch('query 3'), null);

// broken storage never throws
mem.set('legato.searches.v1', '{not json');
assert.deepEqual(h.recentSearches(), []);
console.log('search history tests passed');
