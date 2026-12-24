/**
 * The page the desktop app opens in the browser to sign in (the device flow,
 * RFC 8628): sign in here, check the code matches the one Ambio shows, and
 * approve. Plain HTML and inline script, served under a strict CSP.
 */
import { HEADER, PAGE_STYLE, footer } from './brand.ts'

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
  form, #providers { margin-top: 32px; }
  #providers { display: grid; gap: 10px; }
  label { display: block; font-size: 14px; font-weight: 530; margin: 0 0 8px; }
  input {
    width: 100%; height: 50px; padding: 0 16px; border: 1px solid var(--line); border-radius: 7px; background: var(--paper); color: var(--ink);
    font: inherit; font-size: 17px; margin: 0 0 12px; outline: none;
  }
  input::placeholder { color: var(--body); opacity: 0.7; }
  input:focus { border-color: var(--teal); box-shadow: 0 0 0 3px var(--soft); }
  input.otp { height: 64px; text-align: center; font-size: 30px; font-weight: 550; font-variant-numeric: tabular-nums; letter-spacing: 0.32em; padding-left: calc(16px + 0.32em); }
  button {
    width: 100%; height: 50px; display: flex; align-items: center; justify-content: center; gap: 10px; padding: 0 20px;
    border-radius: 7px; border: 1px solid var(--line); background: var(--paper); color: var(--ink);
    font: inherit; font-weight: 550; letter-spacing: -0.015em; cursor: pointer; margin: 0;
  }
  button svg { width: 18px; height: 18px; flex: none; }
  button:hover { border-color: var(--teal); }
  button.primary { background: var(--accent); border-color: var(--accent); color: var(--on); }
  button.primary:hover { filter: brightness(1.12); }
  button.apple { background: #000; border-color: #000; color: #fff; }
  @media (prefers-color-scheme: dark) { button.apple { background: #fff; border-color: #fff; color: #000; } }
  button:disabled { opacity: 0.55; cursor: default; filter: none; }
  button.link { width: auto; height: auto; display: inline; padding: 0; border: 0; background: none; color: var(--teal); font-weight: 510; font-size: 14px; text-decoration: underline; text-underline-offset: 4px; }
  .or { display: flex; align-items: center; gap: 14px; font-size: 14px; color: var(--body); margin: 24px 0 0; }
  .or::before, .or::after { content: ""; flex: 1; height: 1px; background: var(--line); }
  .or + form { margin-top: 20px; }
  .code {
    margin: 32px 0; padding: 22px 24px; border: 1px solid var(--line); border-radius: 7px; background: var(--paper);
    font-size: 40px; font-weight: 550; letter-spacing: 0.06em; font-variant-numeric: tabular-nums; text-align: center;
  }
  .who { margin-top: 10px; font-size: 15px; color: var(--body); }
  .who strong { color: var(--ink); font-weight: 550; }
  .choices { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .row { display: flex; justify-content: space-between; gap: 12px; margin: 16px 0 0; }
  .problem { color: var(--danger); font-size: 15px; margin-top: 20px; padding-left: 14px; border-left: 3px solid currentColor; }
  .problem:empty { display: none; }
</style>
</head>
<body>
${HEADER}
<main>
  <section id="loading"><p class="small">Loading.</p></section>
  <section id="signin" hidden>
    <h1>Sign in to Ambio</h1>
    <p>New here? Continue the same way and your free account is made for you. It lets your computer and phone reach each other through Ambio's relay, on any network.</p>
    <div id="providers"></div>
    <div class="or" id="or" hidden>or</div>
    <form id="email-form">
      <label for="email">Email</label>
      <input id="email" type="email" autocomplete="email" placeholder="you@example.com" required>
      <button class="primary" type="submit">Continue with email</button>
    </form>
    <form id="otp-form" hidden>
      <p id="sent" class="small" style="margin:0 0 20px"></p>
      <label for="otp">Sign-in code</label>
      <input id="otp" class="otp" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required>
      <button class="primary" type="submit">Sign in</button>
      <div class="row"><button class="link" type="button" id="other">Use another email</button><button class="link" type="button" id="again">Send a new code</button></div>
    </form>
  </section>
  <section id="approve" hidden>
    <h1>Is this your computer?</h1>
    <p>Approve only if Ambio on your computer shows this same code.</p>
    <div class="code" id="code"></div>
    <div class="choices"><button class="primary" id="yes">Approve</button><button id="no">Deny</button></div>
    <p class="who" id="who"></p>
    <p class="who"><button class="link" type="button" id="switch">Use another account</button></p>
  </section>
  <section id="done" hidden>
    <h1 id="done-title"></h1>
    <p id="done-text"></p>
  </section>
  <p class="problem" id="problem" role="alert"></p>
</main>
${footer('Ambio works on your computer without an account. The account is only for the relay.')}
<script>
const config = ${config};
const $ = id => document.getElementById(id);
const names = { apple: 'Apple', google: 'Google', github: 'GitHub' };
const show = id => { for (const s of ['loading', 'signin', 'approve', 'done']) $(s).hidden = s !== id; };
const problem = text => { $('problem').textContent = text || ''; };
let email = '';
async function call(path, body, credentials = 'same-origin') {
  const response = await fetch('/v1/auth' + path, { method: body ? 'POST' : 'GET', credentials, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error((data && (data.message || data.error_description || data.error)) || 'Something went wrong. Try again.');
  return data;
}
async function busy(button, work) {
  button.disabled = true; problem();
  try { await work(); } catch (error) { problem(error.message); } finally { button.disabled = false; }
}
function finish(title, text) { $('done-title').textContent = title; $('done-text').textContent = text; show('done'); }
const codePath = '/device?user_code=' + encodeURIComponent(config.userCode);
// Reading the code with a session binds it to that account for good, so until the person answers it is read without one.
async function ask(user) {
  let code;
  try { code = await call(codePath, undefined, 'omit'); }
  catch { finish('This sign-in has expired', 'Start again from Ambio on your computer: Settings, Account.'); return; }
  if (code.status !== 'pending') { finish('This sign-in was already answered', 'If Ambio is not signed in, start again on your computer: Settings, Account.'); return; }
  email = (user && user.email) || email;
  $('who').innerHTML = email ? 'Signing in as <strong></strong>' : '';
  if (email) $('who').querySelector('strong').textContent = email;
  show('approve');
}
// Approve or Deny: bind the code to this account, then answer. Only the account it is bound to is told the client.
async function answer(path) {
  const code = await call(codePath);
  if (!code.client_id) { finish('This code belongs to another account', 'It was opened with a different Ambio account. On your computer, press Cancel, then sign in again for a new code.'); return false; }
  await call(path, { userCode: config.userCode });
  return true;
}
async function start() {
  if (!config.userCode) { finish('Nothing to sign in', 'Start signing in from Ambio on your computer: Settings, Account.'); return; }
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
  if (!await answer('/device/approve')) return;
  finish('Your computer is signed in.', (email ? 'Ambio on your computer now uses ' + email + '. ' : '') + 'Close this tab and go back to Ambio to connect your phone.');
});
// A browser already signed in to another account: sign it out here, then sign in again.
$('switch').onclick = () => busy($('switch'), async () => {
  await call('/sign-out', {});
  email = ''; $('email').value = '';
  $('providers').replaceChildren(); $('providers').hidden = false; $('email-form').hidden = false; $('otp-form').hidden = true;
  await start();
});
$('no').onclick = () => busy($('no'), async () => {
  if (!await answer('/device/deny')) return;
  finish('Sign-in denied', 'Ambio on that computer was not signed in. You can close this tab.');
});
start();
</script>
</body>
</html>`
}

/** Opens a provider's sign-in for the phone app, in the browser sheet it shows; Better Auth returns to `callbackURL`. */
export function appSignInPage(provider: string, callbackURL: string): string {
  const config = JSON.stringify({ provider, callbackURL }).replace(/</g, '\\u003c')
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign in to Ambio</title>
<style>${PAGE_STYLE}</style></head>
<body>${HEADER}<main><section><h1 id="title">Opening sign-in</h1><p id="text">One moment.</p></section></main>
<script>
const config = ${config};
fetch('/v1/auth/sign-in/social', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provider: config.provider, callbackURL: config.callbackURL, errorCallbackURL: config.callbackURL }) })
  .then(response => response.json()).then(result => { if (!result.url) throw new Error(); location.href = result.url; })
  .catch(() => { document.getElementById('title').textContent = 'Sign-in could not start'; document.getElementById('text').textContent = 'Close this and try again in the Ambio app.'; });
</script></body></html>`
}

/** A one-message page in Ambio's look, such as after adding a sign-in. */
export function messagePage(title: string, text: string): string {
  const escape = (value: string) => value.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title>
<style>${PAGE_STYLE}</style></head>
<body>${HEADER}<main><section><h1>${escape(title)}</h1><p>${escape(text)}</p></section></main>${footer('Ambio works on your computer without an account. The account is only for the relay.')}</body></html>`
}
