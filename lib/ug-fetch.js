// Server-side fetch of an Ultimate Guitar page (browsers cannot do this
// directly because of CORS). Only ultimate-guitar.com links are accepted so
// this never becomes an open proxy.
import { extractUG, isUGUrl, isOfficialUrl, OFFICIAL_MSG } from '../js/ug-extract.js';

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
