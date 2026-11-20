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
- The release audit rejected both `@anthropic-ai/claude-agent-sdk` and
  its optional Windows package. The TypeScript SDK is published under
  [Anthropic's commercial terms](https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/LICENSE.md).
  The prototype is held on `codex/claude-agent-sdk-prototype` pending a
  decision about how to distribute or supply the SDK.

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
