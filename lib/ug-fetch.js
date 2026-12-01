// Server-side fetch of an Ultimate Guitar page (browsers cannot do this
// directly because of CORS). Only ultimate-guitar.com links are accepted so
// this never becomes an open proxy.
import { extractUG, isUGUrl, isOfficialUrl, OFFICIAL_MSG, decodeEntities } from '../js/ug-extract.js';

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml',
  'Accept-Language': 'en-US,en;q=0.9',
};

export async function fetchUG(url) {
  if (!url || !isUGUrl(url)) {
    const e = new Error('Only ultimate-guitar.com links are supported.');
    e.status = 400;
    throw e;
  }
  if (isOfficialUrl(url)) {
    const e = new Error(OFFICIAL_MSG);
    e.status = 422;
    throw e;
  }
  let res;
  try {
    res = await fetch(url, { headers: HEADERS, redirect: 'follow', signal: AbortSignal.timeout(12000) });
  } catch {
    const e = new Error('Could not reach Ultimate Guitar.');
    e.status = 502;
    throw e;
  }
  if (!res.ok) {
    const e = new Error(`Ultimate Guitar answered ${res.status}.`);
    e.status = 502;
    throw e;
  }
  const html = await res.text();
  try {
    return extractUG(html, url);
  } catch (err) {
    err.status = 422;
    throw err;
  }
}

/**
 * Search Ultimate Guitar for songs. Returns the free "Chords" versions only
 * (Pro and Official tabs can't be imported), most-voted first, and whether
 * there are more: { results: [{ title, artist, version, rating, votes, url }], more }.
 * Each batch reads PAGES_PER_BATCH of Ultimate Guitar's result pages (50 Chords tabs each).
 */
const PAGES_PER_BATCH = 3;

async function searchPage(q, page) {
  const url = `https://www.ultimate-guitar.com/search.php?search_type=title&type=300&page=${page}&value=${encodeURIComponent(q)}`;
  let res;
  try {
    res = await fetch(url, { headers: HEADERS, redirect: 'follow', signal: AbortSignal.timeout(12000) });
  } catch {
    const e = new Error('Could not reach Ultimate Guitar.');
    e.status = 502;
    throw e;
  }
  // past the last page Ultimate Guitar answers 404: that just means no more results
  if (res.status === 404) return { results: [], pages: 0 };
  if (!res.ok) {
    const e = new Error(`Ultimate Guitar answered ${res.status}.`);
    e.status = 502;
    throw e;
  }
  const html = await res.text();
  const m = /class="js-store"[^>]*?data-content="([^"]*)"/.exec(html) || /data-content="([^"]*)"[^>]*?class="js-store"/.exec(html);
  if (!m) return { results: [], pages: 0 };
  try {
    const d = JSON.parse(decodeEntities(m[1])).store.page.data;
    return { results: d.results || [], pages: Number(d.pagination && d.pagination.total) || 1 };
  } catch {
    return { results: [], pages: 0 };
  }
}

export async function searchUG(query, batch = 1) {
  const q = String(query || '').trim().slice(0, 80);
  const b = Math.min(10, Math.max(1, Math.floor(Number(batch)) || 1));
  if (q.length < 2) return { results: [], more: false };
  const first = (b - 1) * PAGES_PER_BATCH + 1;
  const pages = [first, first + 1, first + 2];
  // the first page says how many there are, so the others only go out if they exist
  const head = await searchPage(q, first);
  const rest = await Promise.all(pages.slice(1).filter((n) => n <= head.pages).map((n) => searchPage(q, n).catch(() => ({ results: [], pages: 0 }))));
  const raw = [head, ...rest].flatMap((p) => p.results);
  const seen = new Set();
  const results = raw
    .filter((r) => r.type === 'Chords' && r.tab_access_type === 'public' && /^https:\/\/tabs\.ultimate-guitar\.com\/tab\//.test(r.tab_url || ''))
    .filter((r) => !seen.has(r.tab_url) && seen.add(r.tab_url))
    .map((r) => ({
      title: r.song_name,
      artist: r.artist_name,
      version: Number(r.version) || 1,
      rating: Math.round((Number(r.rating) || 0) * 10) / 10,
      votes: Number(r.votes) || 0,
      url: r.tab_url,
    }))
    .sort((a, b2) => b2.votes - a.votes);
  return { results, more: head.pages > pages[pages.length - 1] };
}
