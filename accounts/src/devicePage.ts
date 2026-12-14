/**
 * The page the desktop app opens in the browser to sign in (the device flow,
 * RFC 8628): sign in here, check the code matches the one Ambio shows, and
 * approve. Plain HTML and inline script, served under a strict CSP.
 */
import { MARK, PAGE_STYLE } from './brand.ts'

const ICONS: Record<string, string> = {
  apple: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M16.37 12.6c-.02-2.3 1.88-3.4 1.96-3.46-1.07-1.56-2.73-1.78-3.32-1.8-1.41-.14-2.76.83-3.48.83-.72 0-1.82-.81-3-.79-1.54.02-2.97.9-3.76 2.28-1.6 2.78-.41 6.9 1.15 9.16.76 1.1 1.67 2.34 2.86 2.3 1.15-.05 1.58-.74 2.97-.74 1.38 0 1.77.74 2.98.72 1.23-.02 2.01-1.12 2.76-2.23.87-1.28 1.23-2.52 1.25-2.58-.03-.01-2.39-.92-2.41-3.65zM14.1 5.86c.63-.77 1.06-1.83.94-2.89-.91.04-2.01.61-2.66 1.37-.58.67-1.1 1.76-.96 2.8 1.01.08 2.05-.52 2.68-1.28z"/></svg>',
  google: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M22.6 12.2c0-.7-.1-1.4-.2-2.1H12v4h5.9a5 5 0 0 1-2.2 3.3v2.7h3.6c2.1-1.9 3.3-4.8 3.3-7.9z"/><path fill="#34A853" d="M12 23c3 0 5.5-1 7.3-2.7l-3.6-2.8c-1 .7-2.2 1.1-3.7 1.1-2.9 0-5.3-1.9-6.2-4.5H2.1v2.8A11 11 0 0 0 12 23z"/><path fill="#FBBC05" d="M5.8 14.1a6.6 6.6 0 0 1 0-4.2V7.1H2.1a11 11 0 0 0 0 9.8l3.7-2.8z"/><path fill="#EA4335" d="M12 5.4c1.6 0 3.1.6 4.2 1.7l3.2-3.2A11 11 0 0 0 2.1 7.1l3.7 2.8C6.7 7.3 9.1 5.4 12 5.4z"/></svg>',
  github: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 1.5a10.5 10.5 0 0 0-3.3 20.5c.5.1.7-.2.7-.5v-1.8c-2.9.6-3.5-1.4-3.5-1.4-.5-1.2-1.2-1.5-1.2-1.5-1-.7.1-.7.1-.7 1 .1 1.6 1.1 1.6 1.1.9 1.6 2.5 1.1 3.1.9.1-.7.4-1.1.7-1.4-2.3-.3-4.8-1.2-4.8-5.2 0-1.1.4-2.1 1.1-2.8-.1-.3-.5-1.4.1-2.8 0 0 .9-.3 2.9 1.1a10 10 0 0 1 5.3 0c2-1.4 2.9-1.1 2.9-1.1.6 1.4.2 2.5.1 2.8.7.8 1.1 1.7 1.1 2.8 0 4-2.5 4.9-4.8 5.2.4.3.7 1 .7 2v2.9c0 .3.2.6.7.5A10.5 10.5 0 0 0 12 1.5z"/></svg>',
}

export function devicePage({ userCode, providers }: { userCode: string; providers: string[] }): string {
  const config = JSON.stringify({ userCode, providers, icons: ICONS }).replace(/</g, '\\u003c')
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in to Ambio</title>
<style>${PAGE_STYLE}
  label { display: block; font-size: 13px; font-weight: 550; color: var(--muted); margin: 0 0 6px; }
  input {
    width: 100%; height: 44px; padding: 0 14px; border: 1px solid var(--line); border-radius: 10px; background: var(--field); color: var(--ink);
    font: inherit; margin: 0 0 12px; outline: none; transition: border-color 0.15s, box-shadow 0.15s;
  }
  input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
  input.otp { height: 56px; text-align: center; font: 600 26px/1 ui-monospace, "SF Mono", "Cascadia Mono", Menlo, monospace; letter-spacing: 0.4em; padding-left: calc(14px + 0.4em); }
  button {
    width: 100%; height: 44px; display: flex; align-items: center; justify-content: center; gap: 10px; padding: 0 14px;
    border-radius: 10px; border: 1px solid var(--line); background: var(--card); color: var(--ink);
    font: inherit; font-weight: 600; cursor: pointer; margin: 0 0 10px; transition: filter 0.15s, background 0.15s;
  }
  button svg { width: 18px; height: 18px; flex: none; }
  button:hover { filter: brightness(0.97); }
  button.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); }
  button.apple { background: #000; border-color: #000; color: #fff; }
  @media (prefers-color-scheme: dark) { button.apple { background: #fff; border-color: #fff; color: #000; } button:hover { filter: brightness(1.08); } }
  button:disabled { opacity: 0.55; cursor: default; filter: none; }
  button.link { width: auto; height: auto; display: inline; padding: 0; margin: 0; border: 0; background: none; color: var(--accent); font-weight: 550; font-size: 13px; }
  .or { display: flex; align-items: center; gap: 12px; font-size: 12.5px; color: var(--faint); margin: 8px 0 16px; }
  .or::before, .or::after { content: ""; flex: 1; height: 1px; background: var(--line); }
  .code {
    font: 600 30px/1 ui-monospace, "SF Mono", "Cascadia Mono", Menlo, monospace; letter-spacing: 0.14em; text-align: center;
    padding: 20px 12px; border-radius: 12px; background: var(--accent-soft); color: var(--ink); margin: 0 0 20px;
  }
  .who { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--muted); margin: -8px 0 20px; }
  .who strong { color: var(--ink); font-weight: 600; }
  .row { display: flex; justify-content: space-between; gap: 12px; margin: 2px 0 0; }
  .problem { color: var(--danger); background: var(--danger-soft); font-size: 13px; border-radius: 10px; padding: 10px 12px; margin: 14px 0 0; }
  .problem:empty { display: none; }
  .check { width: 48px; height: 48px; border-radius: 50%; background: var(--accent-soft); color: var(--accent); display: grid; place-items: center; margin: 0 0 16px; }
  .check svg { width: 24px; height: 24px; }
  #done p:last-child { margin: 0; }
</style>
</head>
<body>
<div class="brand">${MARK}<span>Ambio</span></div>
<main>
  <section id="loading"><p style="margin:0">Loading.</p></section>
  <section id="signin" hidden>
    <h1>Sign in to Ambio</h1>
    <p>Your account lets this computer and your phone reach each other through Ambio's relay, on any network.</p>
    <div id="providers"></div>
    <div class="or" id="or" hidden>or</div>
    <form id="email-form">
      <label for="email">Email</label>
      <input id="email" type="email" autocomplete="email" placeholder="you@example.com" required>
      <button class="primary" type="submit">Continue with email</button>
    </form>
    <form id="otp-form" hidden>
      <p id="sent" style="margin:-4px 0 16px"></p>
      <label for="otp">Sign-in code</label>
      <input id="otp" class="otp" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required>
      <button class="primary" type="submit">Sign in</button>
      <div class="row"><button class="link" type="button" id="other">Use another email</button><button class="link" type="button" id="again">Send a new code</button></div>
    </form>
  </section>
  <section id="approve" hidden>
    <h1>Sign in Ambio on your computer?</h1>
    <div class="who" id="who"></div>
    <p>Make sure this code matches the one Ambio shows on your computer.</p>
    <div class="code" id="code"></div>
    <button class="primary" id="yes">Approve</button>
    <button id="no">Deny</button>
  </section>
  <section id="done" hidden>
    <div class="check" id="done-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" d="m5 12.5 4.5 4.5L19 7.5"/></svg></div>
    <h1 id="done-title"></h1>
    <p id="done-text"></p>
  </section>
  <p class="problem" id="problem" role="alert"></p>
</main>
<footer>Ambio works on your computer without an account. The account is only for the relay.<br><a href="https://useambio.com/terms">Terms of use</a>&nbsp;&nbsp;&nbsp;<a href="https://useambio.com/privacy">Privacy policy</a></footer>
<script>
const config = ${config};
const $ = id => document.getElementById(id);
const names = { apple: 'Apple', google: 'Google', github: 'GitHub' };
const show = id => { for (const s of ['loading', 'signin', 'approve', 'done']) $(s).hidden = s !== id; };
const problem = text => { $('problem').textContent = text || ''; };
let email = '';
async function call(path, body) {
  const response = await fetch('/v1/auth' + path, { method: body ? 'POST' : 'GET', credentials: 'same-origin', headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error((data && (data.message || data.error_description || data.error)) || 'Something went wrong. Try again.');
  return data;
}
async function busy(button, work) {
  button.disabled = true; problem();
  try { await work(); } catch (error) { problem(error.message); } finally { button.disabled = false; }
}
function finish(title, text, ok = true) { $('done-title').textContent = title; $('done-text').textContent = text; $('done-icon').hidden = !ok; show('done'); }
// Signed in: claim the code for this session (it must still be waiting), then ask.
async function ask(user) {
  try { await call('/device?user_code=' + encodeURIComponent(config.userCode)); }
  catch { finish('This sign-in has expired', 'Start again from Ambio on your computer: Settings, Devices, Sign in.', false); return; }
  email = (user && user.email) || email;
  $('who').innerHTML = email ? 'Signed in as <strong></strong>' : '';
  if (email) $('who').querySelector('strong').textContent = email;
  show('approve');
}
async function start() {
  if (!config.userCode) { finish('Nothing to sign in', 'Start signing in from Ambio on your computer: Settings, Devices, Sign in.', false); return; }
  $('code').textContent = config.userCode.length === 8 ? config.userCode.slice(0, 4) + '-' + config.userCode.slice(4) : config.userCode;
  const session = await call('/get-session').catch(() => null);
  if (session && session.user) { await ask(session.user); return; }
  for (const provider of config.providers) {
    const button = document.createElement('button');
    button.type = 'button';
    if (provider === 'apple') button.className = 'apple';
    button.innerHTML = config.icons[provider] || '';
    button.append('Continue with ' + names[provider]);
    button.onclick = () => busy(button, async () => { const result = await call('/sign-in/social', { provider, callbackURL: location.href }); location.href = result.url; });
    $('providers').append(button);
  }
  $('or').hidden = !config.providers.length;
  show('signin');
  $('email').focus();
}
async function sendCode() {
  await call('/email-otp/send-verification-otp', { email, type: 'sign-in' });
  $('sent').textContent = 'We sent a 6-digit code to ' + email + '. It works for a few minutes.';
}
$('email-form').onsubmit = event => {
  event.preventDefault();
  busy(event.submitter || $('email-form').querySelector('button'), async () => {
    email = $('email').value.trim();
    await sendCode();
    $('email-form').hidden = true; $('or').hidden = true; $('providers').hidden = true; $('otp-form').hidden = false; $('otp').value = ''; $('otp').focus();
  });
};
$('otp').oninput = () => { $('otp').value = $('otp').value.replace(/\\D/g, '').slice(0, 6); if ($('otp').value.length === 6) $('otp-form').requestSubmit(); };
$('otp-form').onsubmit = event => {
  event.preventDefault();
  busy($('otp-form').querySelector('button.primary'), async () => {
    const result = await call('/sign-in/email-otp', { email, otp: $('otp').value.trim() });
    await ask(result && result.user);
  });
};
$('again').onclick = () => busy($('again'), sendCode);
$('other').onclick = () => { problem(); $('otp-form').hidden = true; $('email-form').hidden = false; $('providers').hidden = false; $('or').hidden = !config.providers.length; $('email').focus(); };
$('yes').onclick = () => busy($('yes'), async () => {
  await call('/device/approve', { userCode: config.userCode });
  finish('Your computer is signed in', (email ? 'Ambio on your computer now uses ' + email + '. ' : '') + 'You can close this tab and go back to Ambio.');
});
$('no').onclick = () => busy($('no'), async () => {
  await call('/device/deny', { userCode: config.userCode });
  finish('Sign-in denied', 'Ambio on that computer was not signed in. You can close this tab.', false);
});
start();
</script>
</body>
</html>`
}
