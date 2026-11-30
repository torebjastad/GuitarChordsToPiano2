// "Sync across devices": sign in with an emailed code (or Google), see sync
// status, sign out, delete the account.
import { openSheet, toast, confirmDialog, esc } from './ui.js';
import { icon } from './icons.js';
import {
  cloudConfigured,
  googleEnabled,
  currentUser,
  sendCode,
  verifyCode,
  signInWithGoogle,
  signOut,
  deleteAccount,
  sync,
  syncStatus,
  onCloudChange,
} from './cloud.js';

const ago = (t) => {
  if (!t) return 'not yet';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 45) return 'just now';
  if (s < 90) return 'a minute ago';
  if (s < 3600) return `${Math.round(s / 60)} minutes ago`;
  if (s < 86400) return `${Math.round(s / 3600)} hours ago`;
  return new Date(t).toLocaleDateString();
};

/** Small status for the library header button: 'off' | 'out' | 'ok' | 'syncing' | 'error'. */
export function cloudBadge() {
  if (!cloudConfigured()) return 'off';
  if (!currentUser()) return 'out';
  return { syncing: 'syncing', error: 'error' }[syncStatus().state] || 'ok';
}

export function openAccount() {
  const sh = openSheet({ title: 'Sync across devices', className: 'account', onClose: () => off() });
  let email = '';
  let codeSent = false;
  let busy = false;
  let msg = '';

  const render = () => {
    const user = currentUser();
    const st = syncStatus();
    if (!cloudConfigured()) {
      sh.body.innerHTML = `<p class="acc-lead">Sync isn't set up on this copy of Legato yet. See "Sync across devices" in the README for the few steps it takes.</p>`;
      return;
    }
    if (user) {
      const line =
        st.state === 'syncing'
          ? '<span class="spinner"></span>Syncing…'
          : st.state === 'error'
            ? `Couldn't sync: ${esc(st.error)}`
            : `Synced ${ago(st.at)}`;
      sh.body.innerHTML = `
        <div class="acc-user">${icon('user')}<div><b>${esc(user.email || 'Signed in')}</b><small class="${st.state === 'error' ? 'err' : ''}">${line}</small></div></div>
        <p class="acc-lead">Your songs and voicing edits are kept the same on every device where you sign in with this account. Where you are in each song stays per device.</p>
        <button class="btn primary wide" data-sync ${st.state === 'syncing' ? 'disabled' : ''}>${icon('loop')}Sync now</button>
        <button class="btn ghost wide" data-signout>Sign out</button>
        <button class="btn ghost wide danger" data-delete>${icon('trash')}Delete my account and synced songs</button>
        <p class="acc-note">Songs stay on this device when you sign out or delete the account.</p>`;
      return;
    }
    sh.body.innerHTML = `
      <p class="acc-lead">Sign in to keep your songs and voicing edits the same on your phone, tablet and computer. No password: we email you a code.</p>
      ${
        googleEnabled()
          ? `<button class="btn ghost wide" data-google>${icon('user')}Continue with Google</button><div class="acc-or"><span>or with email</span></div>`
          : ''
      }
      <label class="field"><span>Email</span><input data-email type="email" autocomplete="email" inputmode="email" value="${esc(email)}" ${codeSent ? 'disabled' : ''} placeholder="you@example.com"></label>
      ${
        codeSent
          ? `<label class="field"><span>Code from the email</span><input data-code type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="10" placeholder="123456"></label>
             <button class="btn primary wide" data-verify ${busy ? 'disabled' : ''}>${busy ? '<span class="spinner"></span>Signing in…' : 'Sign in'}</button>
             <button class="btn ghost wide" data-restart>Use another email</button>`
          : `<button class="btn primary wide" data-send ${busy ? 'disabled' : ''}>${busy ? '<span class="spinner"></span>Sending…' : 'Email me a sign-in code'}</button>`
      }
      ${msg ? `<p class="acc-msg">${esc(msg)}</p>` : ''}
      <p class="acc-note">Your songs and edits are stored in Legato's Supabase database, linked to your email address, and only you can read them. You can delete them at any time here.</p>`;
    (sh.body.querySelector(codeSent ? '[data-code]' : '[data-email]') || {}).focus?.();
  };

  const off = onCloudChange(render);
  render();

  const run = async (fn) => {
    busy = true;
    msg = '';
    render();
    try {
      await fn();
    } catch (e) {
      msg = e.message;
    } finally {
      busy = false;
      render();
    }
  };

  sh.body.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b || b.disabled) return;
    if (b.hasAttribute('data-send')) {
      email = sh.body.querySelector('[data-email]').value.trim();
      if (!/^\S+@\S+\.\S+$/.test(email)) {
        msg = 'Enter your email address first.';
        return render();
      }
      run(async () => {
        await sendCode(email);
        codeSent = true;
        msg = `We sent a code to ${email}. It can take a minute to arrive.`;
      });
    } else if (b.hasAttribute('data-verify')) {
      const code = sh.body.querySelector('[data-code]').value.replace(/\s/g, '');
      run(async () => {
        await verifyCode(email, code);
        toast('Signed in. Syncing your songs…');
      });
    } else if (b.hasAttribute('data-restart')) {
      codeSent = false;
      msg = '';
      render();
    } else if (b.hasAttribute('data-google')) {
      signInWithGoogle();
    } else if (b.hasAttribute('data-sync')) {
      sync();
    } else if (b.hasAttribute('data-signout')) {
      await signOut();
      toast('Signed out. Your songs stay on this device.');
    } else if (b.hasAttribute('data-delete')) {
      if (await confirmDialog('Delete your account and every song synced to it? Songs on this device stay. This cannot be undone.')) {
        run(async () => {
          await deleteAccount();
          toast('Account and synced songs deleted');
        });
      }
    }
  });
  sh.body.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    sh.body.querySelector('[data-verify], [data-send]')?.click();
  });
}
