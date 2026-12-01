// Getting songs in: Ultimate Guitar links (via the app's own /api/ug endpoint,
// a custom proxy, or public CORS proxies as a last resort), pasted text, and a
// bookmarklet that runs on the Ultimate Guitar page itself.
import { extractUG, isUGUrl, isOfficialUrl, OFFICIAL_MSG } from './ug-extract.js';
import { IMPORT_SERVER } from './config.js';
import { detectTiming } from './meter.js';

const PUBLIC_PROXIES = [
  (u) => `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}`,
  (u) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(u)}`,
];

export function findUrl(text) {
  const m = /https?:\/\/[^\s"'<>]+/.exec(String(text || ''));
  return m ? m[0].replace(/[),.]+$/, '') : '';
}

function withUrl(endpoint, url) {
  if (endpoint.includes('{url}')) return endpoint.replace('{url}', encodeURIComponent(url));
  return endpoint + (endpoint.includes('?') ? '&' : '?') + 'url=' + encodeURIComponent(url);
}

async function tryEndpoint(endpoint, url) {
  const r = await fetch(withUrl(endpoint, url), { signal: AbortSignal.timeout(16000) });
  const type = r.headers.get('content-type') || '';
  if (type.includes('json')) {
    const j = await r.json();
    if (r.ok && j.content) return j;
    const err = new Error(j.error || `Import server answered ${r.status}`);
    err.final = r.status === 422; // the page was reached but isn't usable
    throw err;
  }
  if (!r.ok) throw new Error(`Import server answered ${r.status}`);
  const html = await r.text();
  if (!/js-store|UGAPP/.test(html)) throw new Error('No tab data in response');
  return extractUG(html, url);
}

export async function importFromUrl(input, settings) {
  const url = findUrl(input) || input.trim();
  if (!isUGUrl(url)) throw Object.assign(new Error('That does not look like an Ultimate Guitar link.'), { code: 'BAD_URL' });
  if (isOfficialUrl(url)) throw Object.assign(new Error(OFFICIAL_MSG), { code: 'OFFICIAL' });
  const endpoints = [];
  const custom = (settings.proxy || IMPORT_SERVER || '').trim();
  if (custom) endpoints.push(custom);
  // static hosts like GitHub Pages can't run /api/ug, so don't wait on a 404 there
  if (!/\.github\.io$/i.test(location.hostname)) endpoints.push(new URL('api/ug', location.href).href);
  const errors = [];
  for (const ep of endpoints) {
    try {
      return await tryEndpoint(ep, url);
    } catch (e) {
      if (e.final) throw e;
      errors.push(e.message);
    }
  }
  for (const p of PUBLIC_PROXIES) {
    try {
      const r = await fetch(p(url), { signal: AbortSignal.timeout(8000) });
      if (!r.ok) continue;
      return extractUG(await r.text(), url);
    } catch (e) {
      errors.push(e.message);
    }
  }
  throw Object.assign(new Error("Couldn't fetch that page from here."), { code: 'NO_ROUTE', details: errors });
}

/** Search Ultimate Guitar through the import server: { results: [{ title, artist, version, rating, votes, url }], more }. */
export async function searchUG(query, settings, page = 1) {
  const custom = (settings.proxy || IMPORT_SERVER || '').trim();
  const ep = custom || new URL('api/ug', location.href).href;
  const u = new URL(ep);
  u.searchParams.set('q', query);
  if (page > 1) u.searchParams.set('page', page);
  let r;
  try {
    r = await fetch(u.href, { signal: AbortSignal.timeout(16000) });
  } catch {
    throw new Error("Couldn't reach the search. Are you offline?");
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Search answered ${r.status}`);
  return { results: j.results || [], more: !!j.more };
}

/** Bookmarklet: run it on an Ultimate Guitar page to send the song to this app. */
export function bookmarklet(appUrl) {
  const code = `(function(){try{var d=null;try{d=window.UGAPP.store.page.data}catch(e){}if(!d||!d.tab_view){var s=document.querySelector('.js-store');d=JSON.parse(s.getAttribute('data-content')).store.page.data}var t=d.tab||{},v=d.tab_view||{},m=v.meta||{};if(!v.wiki_tab||!v.wiki_tab.content)throw 0;var o={title:t.song_name,artist:t.artist_name,capo:m.capo||0,key:m.tonality||t.tonality_name||'',url:location.href,content:v.wiki_tab.content,s:(v.strummings||[]).slice(0,1).map(function(p){return{bpm:p.bpm,den:p.denuminator,tri:p.is_triplet,n:(p.measures||[]).length}})};location.href=${JSON.stringify(
    appUrl,
  )}+'#ug='+encodeURIComponent(JSON.stringify(o))}catch(e){alert('Open a Chords page on Ultimate Guitar first, then use this bookmark.')}})()`;
  return 'javascript:' + code;
}

/** Song payload handed over by the bookmarklet in the URL hash. */
export function readHashImport() {
  const h = location.hash;
  if (!h.startsWith('#ug=')) return null;
  try {
    const o = JSON.parse(decodeURIComponent(h.slice(4)));
    if (!o || !o.content) return null;
    o.timing = detectTiming({ strummings: o.s, content: o.content });
    delete o.s;
    return o;
  } catch {
    return null;
  }
}
