# Antigravity Google sign-in

Windows, `agy` 1.5.8, 2026-11-19. [Google Antigravity's ACP authentication reference](https://antigravity.google/docs/ide/extensions/acp/).

- The native `agy acp --help` lists `--login`. ACP advertises `oauth-personal`.
- In an isolated temporary home using the CLI's SSH flow, ACP returned
  `-32000` on `session/new`, and print mode reported that authentication was
  required. A separate local `agy acp --login` probe printed the Google
  authorization link on its own line and waited for a code on piped stdin.
  The prompt used the `antigravity.google` callback. The probe ended before
  sending a code.
- On the existing signed-in default profile, the Ambio provider reported
  `signedIn`. A Gemini ACP turn returned `end_turn` with its reply, and a
  Claude Sonnet 4.6 print-mode turn returned `SUCCESS`.
- The Windows Electron Settings smoke test used a fake CLI and a stub browser
  opener. It covered opening sign-in, cancelling, rejecting an invalid code,
  and reaching **Signed in** after a valid code. The guide test opened and
  cancelled the same flow. A simulated signed-out print turn offered sign-in,
  accepted the code and then offered **Send again**. Both existing Windows
  Antigravity transport specs passed.
- Fake-CLI tests cover both login URL layouts, paste and loopback flows,
  verification after the CLI exits, invalid links and codes, cancellation
  of the process tree, timeout, and signed-out failures in ACP and print.

## Real signed-out status probe

Windows, agy 1.5.13. Ambio's provider reported signed in for the normal
Windows profile. The same provider reported signed out after 1.15 seconds
with a temporary home and the CLI's SSH environment, well before the
15-second fallback. The status call did not request a browser. Starting
sign-in in that environment delivered the Google URL to a stub browser
opener, reached the code prompt, and returned signed out after cancellation.

## Live acceptance pending

Starting with a signed-out default profile on Windows, open Settings → Agents,
select Antigravity CLI, and choose **Sign in**. Complete Google's sign-in in
the browser and paste the Antigravity authorization code into Ambio. Confirm
**Signed in**, then run a Gemini turn over ACP and a Claude turn in print mode.
Run `agy` from the terminal to confirm the same sign-in. Check that the guide
and a signed-out failed turn offer the same sign-in flow.

The available Windows account already had a cached login. `agy` reused it
when Ambio's status probe ran under a temporary home. The real Google login
still needs a Windows account with a signed-out Antigravity profile.
