/**
 * The page the desktop app opens in the browser to sign in (the device flow,
 * RFC 8628): sign in here, check the code matches the one Ambio shows, and
 * approve. Plain HTML and inline script, served under a strict CSP.
 */
export function devicePage({ userCode, providers }: { userCode: string; providers: string[] }): string {
  const config = JSON.stringify({ userCode, providers }).replace(/</g, '\\u003c')
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in to Ambio</title>
<style>
  :root { color-scheme: light dark; --fg: #1d1d1f; --muted: #6e6e73; --bg: #f5f5f7; --card: #fff; --line: #d2d2d7; --accent: #2f6fed; }
  @media (prefers-color-scheme: dark) { :root { --fg: #f5f5f7; --muted: #a1a1a6; --bg: #111113; --card: #1c1c1f; --line: #333338; --accent: #6b9bff; } }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--bg); color: var(--fg); font: 15px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  main { width: min(380px, calc(100vw - 32px)); background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 28px; }
  h1 { font-size: 20px; margin: 0 0 6px; }
  p { margin: 0 0 16px; color: var(--muted); }
  .code { font: 600 26px/1 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: 0.12em; text-align: center; padding: 14px; border: 1px dashed var(--line); border-radius: 10px; margin: 0 0 18px; color: var(--fg); }
  label { display: block; font-size: 13px; color: var(--muted); margin: 0 0 6px; }
  input { width: 100%; padding: 10px 12px; border: 1px solid var(--line); border-radius: 8px; background: transparent; color: var(--fg); font: inherit; margin: 0 0 12px; }
  button { width: 100%; padding: 10px 12px; border-radius: 8px; border: 1px solid var(--line); background: transparent; color: var(--fg); font: inherit; font-weight: 600; cursor: pointer; margin: 0 0 10px; }
  button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
  button:disabled { opacity: 0.6; cursor: default; }
  .or { text-align: center; font-size: 13px; color: var(--muted); margin: 6px 0 12px; }
  .problem { color: #d93025; font-size: 13px; min-height: 1em; margin: 4px 0 0; }
  [hidden] { display: none !important; }
</style>
</head>
<body>
<main>
  <section id="signin" hidden>
    <h1>Sign in to Ambio</h1>
    <p>To use Ambio's relay from this computer. Ambio itself works without an account.</p>
    <div id="providers"></div>
    <div class="or" id="or" hidden>or with email</div>
    <form id="email-form">
      <label for="email">Email</label>
      <input id="email" type="email" autocomplete="email" required>
      <button class="primary" type="submit">Email me a code</button>
    </form>
    <form id="otp-form" hidden>
      <label for="otp">The code we emailed you</label>
      <input id="otp" inputmode="numeric" autocomplete="one-time-code" required>
      <button class="primary" type="submit">Sign in</button>
    </form>
  </section>
  <section id="approve" hidden>
    <h1>Sign in Ambio on your computer?</h1>
    <p>Check that this matches the code Ambio shows, then approve.</p>
    <div class="code" id="code"></div>
    <button class="primary" id="yes">Approve</button>
    <button id="no">This isn't me</button>
  </section>
  <section id="done" hidden>
    <h1 id="done-title"></h1>
    <p id="done-text"></p>
  </section>
  <p class="problem" id="problem"></p>
</main>
<script>
const config = ${config};
const $ = id => document.getElementById(id);
const names = { apple: 'Apple', google: 'Google', github: 'GitHub' };
const show = id => { for (const s of ['signin', 'approve', 'done']) $(s).hidden = s !== id; };
const problem = text => { $('problem').textContent = text || ''; };
async function call(path, body) {
  const response = await fetch('/v1/auth' + path, { method: body ? 'POST' : 'GET', credentials: 'same-origin', headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error((data && (data.message || data.error_description || data.error)) || 'Something went wrong. Try again.');
  return data;
}
function finish(title, text) { $('done-title').textContent = title; $('done-text').textContent = text; show('done'); }
// Signed in: claim the code for this session (it must still be waiting), then ask.
async function ask() {
  try { await call('/device?user_code=' + encodeURIComponent(config.userCode)); show('approve'); }
  catch (error) { finish('This code has expired', 'Start signing in again from Ambio on your computer.'); }
}
async function start() {
  if (!config.userCode) { finish('No sign-in code', 'Start signing in from Ambio on your computer.'); return; }
  $('code').textContent = config.userCode;
  const session = await call('/get-session').catch(() => null);
  if (session && session.user) { await ask(); return; }
  for (const provider of config.providers) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Continue with ' + names[provider];
    button.onclick = async () => {
      problem();
      try { const result = await call('/sign-in/social', { provider, callbackURL: location.href }); location.href = result.url; } catch (error) { problem(error.message); }
    };
    $('providers').append(button);
  }
  $('or').hidden = !config.providers.length;
  show('signin');
}
$('email-form').onsubmit = async event => {
  event.preventDefault(); problem();
  try { await call('/email-otp/send-verification-otp', { email: $('email').value, type: 'sign-in' }); $('email-form').hidden = true; $('otp-form').hidden = false; $('otp').focus(); } catch (error) { problem(error.message); }
};
$('otp-form').onsubmit = async event => {
  event.preventDefault(); problem();
  try { await call('/sign-in/email-otp', { email: $('email').value, otp: $('otp').value.trim() }); } catch (error) { problem(error.message); return; }
  await ask();
};
$('yes').onclick = async () => {
  problem();
  try { await call('/device/approve', { userCode: config.userCode }); finish('Signed in', 'You can close this tab and go back to Ambio.'); } catch (error) { problem(error.message); }
};
$('no').onclick = async () => {
  problem();
  try { await call('/device/deny', { userCode: config.userCode }); finish('Sign-in refused', 'Ambio on that computer was not signed in. You can close this tab.'); } catch (error) { problem(error.message); }
};
start();
</script>
</body>
</html>`
}
