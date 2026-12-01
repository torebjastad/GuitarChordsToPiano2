// Recent searches in Add a song, with their results, so a search can be run
// again at once (also after the app has been closed). Only searches the
// person used are kept (they pressed Search, or opened, previewed or added a
// result), not every half-typed query from searching as you type.
const KEY = 'legato.searches.v1';
const MAX = 10; // searches in the list
const MAX_WITH_RESULTS = 6; // the newest ones also keep their results
export const FRESH_MS = 6 * 60 * 60 * 1000; // saved results are used for 6 hours

const read = () => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY));
    return Array.isArray(v) ? v.filter((e) => e && typeof e.q === 'string') : [];
  } catch {
    return [];
  }
};
const write = (list) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // storage full or blocked: recent searches are a convenience, so just skip
  }
};
const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

// results seen this session, whether or not the search was kept
const session = new Map();

/** Recent searches, newest first: [{ q, at }]. */
export function recentSearches() {
  return read().map(({ q, at }) => ({ q, at }));
}

/** Results of an earlier search that are still fresh: { results, page, more } or null. */
export function cachedSearch(q, now = Date.now()) {
  const k = q.trim().toLowerCase();
  const s = session.get(k);
  if (s && now - s.at < FRESH_MS) return s;
  const e = read().find((x) => same(x.q, q));
  if (e && e.results && now - e.at < FRESH_MS) return { results: e.results, page: e.page || 1, more: !!e.more, at: e.at };
  return null;
}

/** Note the results a search got (kept for this session; stored too if the search is in the list). */
export function noteResults(q, data, now = Date.now()) {
  const k = q.trim().toLowerCase();
  const entry = { results: data.results, page: data.page || 1, more: !!data.more, at: now };
  session.set(k, entry);
  const list = read();
  const i = list.findIndex((x) => same(x.q, q));
  if (i >= 0 && i < MAX_WITH_RESULTS) {
    list[i] = { ...list[i], ...entry };
    write(list);
  }
}

/** Put a search at the top of the list (with its results, if this session has them). */
export function rememberSearch(q, now = Date.now()) {
  q = q.trim();
  if (q.length < 3) return;
  const s = session.get(q.toLowerCase());
  const list = read().filter((x) => !same(x.q, q));
  list.unshift(s ? { q, ...s } : { q, at: now });
  list.length = Math.min(list.length, MAX);
  // only the newest few keep their results, so the list stays small
  for (let i = MAX_WITH_RESULTS; i < list.length; i++) list[i] = { q: list[i].q, at: list[i].at };
  write(list);
}

export function forgetSearch(q) {
  write(read().filter((x) => !same(x.q, q)));
  session.delete(q.trim().toLowerCase());
}

export function clearSearches() {
  write([]);
  session.clear();
}
