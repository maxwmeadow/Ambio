# Privacy

Ambio is local-first. Indexing, project maps and architecture history stay on
your machine. Optional integrated chat sends your messages and the project
context its agent reads to the model service you configure.

## What stays on your machine

- **Your source code during indexing.** Ambio reads it locally to build the
  map; indexing does not upload it. Integrated chat has the separate behavior
  described below.
- **Project maps and history:** systems, layout, sheets, the change journal
  and agent activity, stored under `~/.ambio/data`.
- **Settings and the project list:** `~/.ambio`.
- **Dictation audio.** The microphone opens when you choose Dictate and stays
  open until you finish or cancel, including while the window is minimized.
  Closing the message panel also ends it. The
  bundled speech model transcribes audio on this device and Ambio discards
  the recording from memory. The text goes into the editable message draft.
- **Logs:** `~/.ambio/logs`, rotated automatically and capped at a few
  megabytes. They exist so you can look at them or choose to share them.

## What leaves your machine

- **Notifications on iPhone.** If you turn them on, the paired computer tells
  your phone when an agent needs you, finishes or can't finish, through
  Ambio's relay and Apple. The conversation's title, its project and what the
  agent said travel encrypted with a key only that computer and your phone
  hold. The relay and Apple see your phone's notification address, when one is
  sent, which of those three it is, and a code that says two are about the
  same conversation without saying which. The relay keeps none of it. The
  phone shows the text on its Lock Screen as iPhone Settings allow.

- **Live Activities on iPhone.** Ambio follows a running turn you start or
  open on your phone. You can turn that off under Notifications, or follow
  one from its conversation menu. The Lock Screen and Dynamic Island show the agent,
  elapsed time and status. If you choose previews, people who can see your
  screen may also see the conversation title, a question and its choices.
  The title stays on the phone. For background updates, the paired computer
  sends the relay and Apple a temporary activity token, timing and status.
  Question previews travel encrypted with a key unique to that activity.
  Replies go through the paired connection after opening Ambio. You can stop
  following one from the same menu.

- **Update checks.** Ambio periodically asks GitHub Releases whether a newer
  version exists. That request carries no information about you, your code or
  your projects beyond what any download from GitHub does (your IP address
  and Ambio's version).
- **Updates for your agents.** Ambio asks npm, and Anthropic for Claude Code,
  for the newest version of the agent CLIs you have installed, and updates
  them. Those requests name the CLI and nothing about you or your projects.
  An update downloads from wherever that CLI's own updater does. Turn off
  "Keep agents up to date" in Settings, Agents to stop the updating; opening
  that page still looks up the newest versions.
- **Nothing to draw the interface.** Fonts and every other asset ship with
  the app; Ambio loads nothing from the internet to display itself.
- **Bug reports you submit.** "Report a bug" opens a
  GitHub issue in your browser with your OS and Ambio version filled in;
  you see and edit everything before submitting. "Copy diagnostics" puts a
  report on your clipboard, with your home directory replaced by `~`. Full
  diagnostics include recent logs and may contain sensitive project details.
  Review them before sharing.

Ambio does not collect usage analytics.

## Your coding agents

When you connect an agent (Claude Code, Cursor, Codex, …), the agent talks to
Ambio over a local connection on your machine. The agent may send source and
project context to its model provider under that provider's terms, including
when you map a project. Available commands and file permissions depend on the
client and platform. Claude Code mapping uses full access without action
approval prompts.

## Ambio chat

Integrated chat is optional. You connect an eligible ChatGPT plan or choose
a model service and supply its API key (local compatible services can run
without one). Your messages, attached
architecture context, and code or command results the coding agent reads are
sent to that service for inference. Its privacy, retention and billing terms
apply. A locally running harness does not make a cloud model offline.

Requests go from this computer to your chosen service through a local
credential proxy. They do not go through an Ambio inference backend. The agent
receives a temporary local token; your real service key stays in Electron's
main process. Keys use the operating system's secure storage when available.
If secure storage is unavailable, the key stays in memory for this app session
and you must enter it again after restarting; Ambio does not save it as plaintext.

ChatGPT sign-in opens OpenAI's authorization in your browser. Account profiles,
registration IDs and OAuth tokens use OS-encrypted storage under
`~/.ambio/chatgpt`; secure storage is required, with no plaintext fallback.
The main process renews these credentials and injects the selected account's
token only into public OpenAI API requests. The bundled agent and its tools
receive only the local proxy capability, never the OpenAI token. Plan requests
use non-stored streaming Responses; OpenAI still receives and processes the
conversation and context under its terms and your plan controls. They do not
fall back to API-key billing or another account. Manage usage opens ChatGPT's
usage controls. Sign out clears the selected connection's local tokens and
attempts revocation; Ambio reports if remote revocation cannot be confirmed.

Conversations and the harness's local history/cache live under `~/.ambio/chat`.
They may contain source and command output. They are not included in map exports
or automatically shared. Delete all Ambio data also removes this chat data and
saved keys and ChatGPT connections. This removes local credentials; to remove
remote grants, disconnect Ambio in ChatGPT Settings as well. The bundled harness may fetch supporting packages from npm into its
local cache; automatic conversation sharing and harness updates are disabled.

During setup mapping, Ambio chat can read files and draft the map for review.
Its mapping tool permissions block source edits and shell commands. Outside
mapping, coding turns can change your project and use interactive action
approvals. Changes already made persist when you stop a turn.

## If this changes

Should Ambio ever offer crash reporting, it will be off unless you turn it on,
it will never include code, file names, paths or project names, and this page
will list exactly what is sent before the option ships.
