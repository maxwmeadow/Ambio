# Claude Agent SDK verification

Windows, 2026-11-19. The transport prototype used Claude Agent SDK 0.3.329
with installed Claude Code 2.1.322.

- The SDK's spawn callback ran the installed executable. Initialization,
  text, the result, and the replay of a user-message UUID all arrived.
- Live Ask me, Allow edits, Auto and Full access runs asked one
  `AskUserQuestion` through `canUseTool` and received the answer through
  `updatedInput.answers`. The SDK emitted a general callback-shadowing
  warning for Full access and still delivered `AskUserQuestion`.
- A signed-out CLI returned an `authentication_failed` assistant message
  followed by an error result containing the same sign-in message.
- The stand-in covered the SDK handshake, streaming text, steering,
  interrupt and the handoff from a slash command to the requested turn.
- Licensing: the SDK is under
  [Anthropic's commercial terms](https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/LICENSE.md).
  After the MPL-2.0 relicense it is approved by name in the notices check,
  and its per-platform Claude Code packages are excluded by `build.files`
  and skipped by the check.

## Parity on the merged branch

Windows, 2026-11-20, Claude Code 2.1.322 and SDK 0.3.329, on
`claude/native-sign-in` with the three sign-in providers merged. A live
probe in temporary projects (its own permission desk and MCP peer) passed:

- a turn stopped before any output, then the next turn (Claude had no
  session to resume, so Ambio started it fresh with the conversation);
- an attached image with a slash command run before the request;
- a subagent's tool calls shown as the subagent's;
- Ask and Propose refused file edits;
- the person's own project MCP server loaded beside Ambio's;
- AskUserQuestion through the desk, a correction sent mid-turn recorded as
  `sent`, a receipt read after a simulated restart reporting the live pid as
  interrupted, no console window, Stop, then a resumed turn;
- the version floor refusing 2.1.321.

Packaging: a Windows installer built from the prototype contained the SDK
library and no `claude-agent-sdk-<platform>` package (`asar list`). The
earlier size baseline was packed from a checkout with stray build logs, so
it is not a fair before/after comparison.

## Native sign-in

Claude Code 2.1.322 on Windows printed its browser URL on `claude.com` and
waited for a code with ordinary pipes and a hidden process window. Cancel
ended the isolated CLI process. Ambio uses the normal profile in production.
Stand-in tests cover status, one sign-in per client, code entry, cancellation,
failure redaction, protection for environment credentials and sign-out.
The Windows Electron delivery spec also covers the guide, a signed-out turn,
resending the prompt, and signing out from Settings.
A completed browser sign-in with a real account and a macOS run remain
manual checks.
