// Accounts and sync across devices, through Supabase.
//
// No client library: this talks to Supabase's two web APIs with fetch, so
// every step is visible.
//
//   Auth (GoTrue), at /auth/v1
//     POST /otp       email me a one-time code (creates the account the first time)
//     POST /verify    trade email + code for a session: an access token (a JWT,
//                     valid for about an hour) and a refresh token
//     POST /token?grant_type=refresh_token   get a new access token before it expires
//     POST /logout    end the session
//     GET  /authorize?provider=google   "Continue with Google": Google signs you
//                     in and sends you back here with the tokens in the address
//
//   Database (PostgREST), at /rest/v1
//     GET  /songs     your songs (only yours: Row Level Security in Postgres checks
//                     the user id inside the access token; see supabase/schema.sql)
//     POST /songs     insert or update ("upsert") songs
//     POST /rpc/delete_my_account
//
// Every request carries the project's publishable key ("apikey", safe to ship in
// the app) and, once signed in, the access token, which is what identifies you.
//
// Sync: each song has a revision (a timestamp bumped on every edit). For each
// song the newer revision wins, so edits to different songs on different devices
// both survive. Deletions are remembered with their own revision so they spread too.
import { SUPABASE_URL, SUPABASE_KEY, SUPABASE_GOOGLE } from './config.js';
import { loadSongs, storeSongs, loadDeleted } from './store.js';

const SESSION = 'legato.auth.v1';
const LAST_SYNC = 'legato.synced.v1';

export const cloudConfigured = () => !!(SUPABASE_URL && SUPABASE_KEY);
export const googleEnabled = () => cloudConfigured() && !!SUPABASE_GOOGLE;

// ------------------------------------------------------------ session

let session = null;
try {
  session = JSON.parse(localStorage.getItem(SESSION));
} catch {
  session = null;
}

function setSession(s) {
  session = s
    ? {
        access_token: s.access_token,
        refresh_token: s.refresh_token,
        expires_at: s.expires_at || Math.floor(Date.now() / 1000) + (Number(s.expires_in) || 3600),
        user: s.user ? { id: s.user.id, email: s.user.email } : session && session.user,
      }
    : null;
  if (session) localStorage.setItem(SESSION, JSON.stringify(session));
  else localStorage.removeItem(SESSION);
  emit();
}

export const currentUser = () => (session ? session.user : null);

class CloudError extends Error {}

export async function call(path, { method = 'GET', body, auth = true, headers = {} } = {}) {
  const h = { apikey: SUPABASE_KEY, ...headers };
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (auth) {
    const token = await accessToken();
    if (!token) throw new CloudError('Not signed in');
    h.Authorization = `Bearer ${token}`;
  }
  let res;
  try {
    res = await fetch(SUPABASE_URL.replace(/\/$/, '') + path, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new CloudError("Can't reach the sync server. Are you offline?");
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const msg = (data && (data.msg || data.message || data.error_description || data.error)) || `HTTP ${res.status}`;
    const e = new CloudError(msg);
    e.status = res.status;
    throw e;
  }
  return data;
}

/** A valid access token, refreshed first if it is about to expire. */
async function accessToken() {
  if (!session) return null;
  if (session.expires_at * 1000 - Date.now() > 60000) return session.access_token;
  try {
    const s = await call('/auth/v1/token?grant_type=refresh_token', {
      method: 'POST',
      auth: false,
      body: { refresh_token: session.refresh_token },
    });
    setSession(s);
    return session.access_token;
  } catch (e) {
    // a revoked or expired refresh token means signing in again; being offline doesn't
    if (e.status === 400 || e.status === 401) setSession(null);
    throw e;
  }
}

// ------------------------------------------------------------ signing in and out

/** Email a one-time sign-in code. */
export async function sendCode(email) {
  await call('/auth/v1/otp', { method: 'POST', auth: false, body: { email, create_user: true } });
}

/** Trade the emailed code for a session, then sync. */
export async function verifyCode(email, code) {
  const s = await call('/auth/v1/verify', { method: 'POST', auth: false, body: { type: 'email', email, token: code } });
  setSession(s);
  sync();
}

/** Leave for Google's sign-in page; readAuthRedirect() picks up the result when it sends you back. */
export function signInWithGoogle() {
  const back = location.origin + location.pathname;
  location.href = `${SUPABASE_URL.replace(/\/$/, '')}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(back)}`;
}

/** After an OAuth redirect the tokens are in the address (#access_token=...). Returns true if it handled one. */
export function readAuthRedirect() {
  const h = location.hash;
  if (!/(^#|&)(access_token|error_description)=/.test(h)) return false;
  const p = new URLSearchParams(h.slice(1));
  history.replaceState(null, '', location.pathname + '#/');
  if (p.get('access_token')) {
    setSession({
      access_token: p.get('access_token'),
      refresh_token: p.get('refresh_token'),
      expires_at: Number(p.get('expires_at')) || undefined,
      expires_in: p.get('expires_in'),
      user: userFromToken(p.get('access_token')),
    });
    sync();
  } else {
    status = { ...status, state: 'error', error: p.get('error_description') || 'Sign-in failed' };
    emit();
  }
  return true;
}

// the access token is a JWT; its middle part holds the user id ("sub") and email
function userFromToken(jwt) {
  try {
    const b64 = jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(decodeURIComponent(escape(atob(b64))));
    return { id: claims.sub, email: claims.email };
  } catch {
    return null;
  }
}

export async function signOut() {
  try {
    if (session) await call('/auth/v1/logout', { method: 'POST' });
  } catch {
    /* signing out locally is what matters */
  }
  setSession(null);
  localStorage.removeItem(LAST_SYNC);
}

/** Delete the account and everything synced to it (songs on this device stay). */
export async function deleteAccount() {
  await call('/rest/v1/rpc/delete_my_account', { method: 'POST', body: {} });
  setSession(null);
  localStorage.removeItem(LAST_SYNC);
}

// ------------------------------------------------------------ sync

/**
 * Decide what to do with each song.
 *   local:   [{ id, rev }]        songs on this device
 *   deleted: { id: rev }          songs deleted on this device, and when
 *   remote:  [{ id, rev, deleted }]
 * Returns ids to pull (cloud is newer), push (this device is newer), pushDelete
 * (deleted here, still in the cloud) and drop (deleted elsewhere after our last change).
 */
export function planSync(local, deleted, remote) {
  const plan = { pull: [], push: [], pushDelete: [], drop: [] };
  const rem = new Map(remote.map((r) => [r.id, r]));
  const seen = new Set();
  for (const s of local) {
    seen.add(s.id);
    const r = rem.get(s.id);
    const rev = s.rev || 0;
    if (!r) plan.push.push(s.id);
    else if (r.deleted) (r.rev >= rev ? plan.drop : plan.push).push(s.id);
    else if (r.rev > rev) plan.pull.push(s.id);
    else if (r.rev < rev) plan.push.push(s.id);
  }
  for (const [id, when] of Object.entries(deleted)) {
    if (seen.has(id)) continue;
    seen.add(id);
    const r = rem.get(id);
    if (!r || r.deleted) continue;
    if (r.rev > when) plan.pull.push(id); // edited elsewhere after it was deleted here: keep it
    else plan.pushDelete.push(id);
  }
  for (const r of remote) if (!seen.has(r.id) && !r.deleted) plan.pull.push(r.id);
  return plan;
}

let status = { state: 'idle', at: Number(localStorage.getItem(LAST_SYNC)) || 0, error: '' };
const listeners = new Set();
export const syncStatus = () => status;
export function onCloudChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function emit() {
  for (const fn of listeners) fn(status, currentUser());
}

let hooks = { beforeSync() {}, afterPull() {} };
let running = null;
let again = false;
let soonTimer = 0;

/** beforeSync: flush unsaved edits; afterPull: songs in storage changed. */
export function startCloud(h) {
  hooks = { ...hooks, ...h };
  if (!cloudConfigured()) return;
  readAuthRedirect();
  sync();
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && sync());
  window.addEventListener('online', () => sync());
}

/** Sync shortly (after a burst of edits). */
export function syncSoon() {
  if (!session) return;
  clearTimeout(soonTimer);
  soonTimer = setTimeout(sync, 1500);
}

export function sync() {
  if (!cloudConfigured() || !session) return Promise.resolve();
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    status = { ...status, state: 'syncing', error: '' };
    emit();
    try {
      hooks.beforeSync();
      const remote = (await call('/rest/v1/songs?select=id,rev,deleted')) || [];
      const local = loadSongs();
      const plan = planSync(local, loadDeleted(), remote);

      if (plan.pull.length) {
        const rows = [];
        for (let k = 0; k < plan.pull.length; k += 40) {
          const ids = plan.pull.slice(k, k + 40).map((id) => `"${id.replace(/"/g, '')}"`).join(',');
          rows.push(...((await call(`/rest/v1/songs?select=id,rev,data&id=in.(${encodeURIComponent(ids)})`)) || []));
        }
        const songs = rows.filter((r) => r.data).map((r) => ({ ...r.data, id: r.id, rev: r.rev }));
        storeSongs(songs);
      }
      if (plan.drop.length) storeSongs([], plan.drop);

      const byId = new Map(local.map((s) => [s.id, s]));
      const deleted = loadDeleted();
      const up = [
        ...plan.push.map((id) => {
          const { pos, opened, ...data } = byId.get(id);
          return { id, rev: data.rev || 0, deleted: false, data };
        }),
        ...plan.pushDelete.map((id) => ({ id, rev: deleted[id], deleted: true, data: null })),
      ];
      for (let k = 0; k < up.length; k += 20) {
        await call('/rest/v1/songs?on_conflict=user_id,id', {
          method: 'POST',
          body: up.slice(k, k + 20),
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        });
      }
      if (plan.pull.length || plan.drop.length) hooks.afterPull();
      const at = Date.now();
      localStorage.setItem(LAST_SYNC, String(at));
      status = { state: 'ok', at, error: '', pulled: plan.pull.length + plan.drop.length, pushed: up.length };
    } catch (e) {
      status = { ...status, state: session ? 'error' : 'idle', error: e.message };
    } finally {
      running = null;
      emit();
      if (again) {
        again = false;
        sync();
      }
    }
  })();
  return running;
}
