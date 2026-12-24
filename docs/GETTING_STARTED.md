# Ambio desktop guide

See the [README](../README.md) for an overview and the launch film.

- [Install](#install)
- [Map your first project](#map-your-first-project)
- [Talk to your agents](#talk-to-your-agents)
- [Your data](#your-data)
- [File policy](#file-policy)
- [Uninstall](#uninstall)

## Install

Download the installer for your platform from the
[GitHub Releases](https://github.com/maxwmeadow/Ambio/releases). Ambio is
a single application: it brings its own runtime, so there is nothing else to
install before connecting your coding agent.

Early builds are not yet code-signed, so your operating system will warn you
the first time you open Ambio:

- **macOS** - open the `.dmg`, drag Ambio to Applications and open it. When
  macOS says it cannot verify the developer, open **System Settings → Privacy &
  Security**, scroll to the message about Ambio and choose **Open Anyway**.
- **Windows** - run the installer. If SmartScreen shows "Windows protected your
  PC", choose **More info → Run anyway**.
- **Linux** - make the AppImage executable (`chmod +x Ambio-*.AppImage`) and
  run it.

Ambio checks GitHub Releases for new versions. On Windows and Linux (AppImage)
updates download in the background and install when you restart; on macOS
Ambio tells you when a new version is available.

On first launch, Ambio opens Harbor, a bundled sample project with a guided tour.
You can reopen it from **Help → Getting Started**.

Opening a folder from Ambio's home screen or **File → Open Folder** walks you
through mapping it. Opening a folder or file from outside Ambio (your file
manager or the command line) starts in Code instead; when you want an
architecture view, switch to Map and choose **Map Project**. Ambio keeps
indexed source in Unsorted until it has a home.

Use **File → Open File**, drop a file onto the window, or pick Ambio from your
file manager’s **Open With** menu to edit a UTF-8 file. On Linux, enable
**Settings → Advanced → Desktop integration** from the AppImage first.
Install the command-line launcher from the same settings page to open a folder
with `ambio .` or a file with `ambio path/to/file`. Ambio also accepts
`ambio://open?path=/absolute/path` links.

Indexing and map storage run on your machine. Review the agent's data and access
details before starting a mapping run. See [Privacy](../PRIVACY.md).

## Map your first project

1. Open a codebase in Ambio.
2. Review which folders and files belong in the index.
3. Choose who maps it. An agent Ambio runs (Claude Code, Codex, Copilot CLI,
   Antigravity CLI, Grok Build, Muse Code, or Ambio chat) maps it when you press **Map**, with its
   progress shown live; pick its model beside the button. You can also map from
   your own terminal or another app: add Ambio to that agent, start a new
   session in the project folder and send it the request shown. The draft
   appears in Ambio when it is done.
4. Review the proposed systems, nesting, and file placement.
5. Approve the proposal to make it the live canvas state.

The currently supported installers are:

- Claude (Claude Code CLI and Claude Desktop)
- GitHub Copilot (VS Code extension and Copilot CLI)
- Codex
- Grok Build CLI
- Meta Muse Code CLI
- Cursor
- Windsurf
- Antigravity
- JetBrains IDEs (IntelliJ, WebStorm, PyCharm, and siblings)
- Zed

Then the daily loop: open **Review Changes** to see what changed while you
were away; draw the next piece on a **sheet** and send it to an agent; watch it
arrive on the map; check what was built against what you drew. Agents can
start the loop too, by drawing their plan on a sheet for you to confirm.

The mapping command is harness-dependent. For example, Codex uses `$ambio-map`, Claude Code uses `/ambio-map`, and Antigravity uses its installed `ambio-map` skill. The setup screen always shows the correct instruction for the selected harness.

For Grok Build and Muse Code, install and sign in to the vendor's CLI, then
choose it in guided setup to **Map with** that agent, or send it work from
the agent panel. Ambio starts it in the project with its tools attached.
To add Ambio to your own terminal sessions too, use **Settings → Agents**;
this installs mapping, inbox and build skills. Account sign-in and plan
usage stay with the vendor's client. Signed-in live trials are tracked in
[the client test guide](testing/GROK_MUSE_CLIENTS.md).

Agents keep working when the Ambio window is closed: Ambio's background
service starts when an agent needs it and stops again when it has been idle.

## Talk to your agents

**Message Agent** opens one conversation panel for every agent. Choose where a
message goes under **Deliver to**; the info button beside it explains how each
agent works from the panel and what it can do, and the first time you choose an
agent Ambio shows that explanation until you confirm it.

- **Ask** reads and answers; **Propose** draws the change on your map for you
  to approve; **Build** changes code and hands the result back for review.
- Pick the model beside the request type. Agents Ambio runs offer the models
  they publish; Ambio chat offers its service's models.
- Agents Ambio runs need only their CLI, signed in. Antigravity's and Cursor's
  CLIs also need Ambio added to their app, which setup does when you press Map
  (it says exactly what it changes). Agents in other apps need
  Ambio added once (Settings → Agents) and stay attached to the conversation
  after the first message.
- While an agent works, its turn shows what it is doing and, where the agent
  shares it, what it is thinking. Files it names in its reply are links that
  take you to them on the map.
- What an agent proposes - a new system, a file or system moved or renamed, a
  new dependency - waits under **To review** in the sheet rail until you
  confirm or reject it.

**Ambio chat** is Ambio's own agent, using your model service. In
**Settings → Agents**, connect an eligible ChatGPT plan (sign in with OpenAI in
your browser; no API key), or choose OpenAI, Anthropic, Google, or an
OpenAI-compatible service, enter your API key, test the connection, and save. Local compatible
services can use a loopback HTTP URL without a key. Set each service's context
window to match your model. A conversation keeps its service; start a new one
to use another agent.

The local OpenCode harness is bundled with Ambio. Conversations resume after
restarting; unfinished work is never silently resent. Actions needing permission
and agent questions appear in the conversation, and Stop interrupts the turn.
Provider calls use your account and may incur charges. A cloud model receives the
messages and context its agent reads; see [Privacy](../PRIVACY.md). Keys use secure
OS storage, or remain in memory only when a secure keychain is unavailable.

## Your data

Everything lives in `~/.ambio` (`%USERPROFILE%\.ambio` on Windows):
project maps and their history in `data/`, logs in `logs/`, settings in
`settings.json`. Ambio never changes your code unless an agent you connected
does.

- **Backups.** Ambio keeps a daily copy of each project's map for a week.
  Restore one from Project Settings → Map backups.
- **Recently Deleted.** A deleted map can be restored from the launcher for
  30 days.
- **Moving computers.** File → Export Map saves a project's map to a
  `.ambiomap` file; File → Import Map opens it on another computer and asks
  where the code lives there. Backups sit next to the map, so exporting is
  also the way to keep a copy somewhere else.
- **Moved a folder?** Ambio notices and asks where it went; the map follows.
- **Something wrong?** Report a bug and Copy diagnostics are on the launcher
  and in the Help menu. Full diagnostics include recent logs and may contain
  sensitive project details. Review them before sharing.

## File policy

Every language below is read for symbols (functions, classes, methods) and
for the links between files. What an investigation run can see depends on
whether Ambio has a recorder for the language; runs always use your own
installed toolchain.

| Language | Files | Links between files | Investigation runs |
|---|---|---|---|
| TypeScript / JavaScript | `.ts` `.tsx` `.js` `.mjs` `.cjs` `.jsx` | imports, `require`, dynamic `import()` | calls, arguments, returns, crashes |
| Python | `.py` | imports (from a monorepo folder's source root too) | calls, arguments, returns, crashes |
| Ruby | `.rb` | `require_relative`, `require` of project files | calls, arguments, returns, crashes |
| Go | `.go` | package imports through `go.mod` | calls, arguments, returns, returned errors, panics |
| Java / Kotlin | `.java` `.kt` `.kts` | class and wildcard imports | calls, arguments, returns, crashes |
| Scala / Groovy | `.scala` `.sc` `.groovy` | class and wildcard imports (JVM names) | calls, arguments, returns, crashes (the same JVM recorder) |
| C# | `.cs` | the types a file uses, from its own namespace and its `using`s | calls, arguments, returns (awaited results for `async`), crashes |
| Rust | `.rs` | `mod`, and `use` within the crate | calls, arguments, returns, returned errors, panics |
| C / C++ | `.c` `.h` `.cpp` `.cc` `.cxx` `.c++` `.hpp` `.hxx` `.hh` | `#include` (quoted, and `<dir/file.h>` in the project) | exit code and output |
| PHP | `.php` | `require`/`include`, `use` (PSR-4 layout) | calls, arguments, returns, crashes |
| Swift | `.swift` | `import` of a module folder in the project | exit code and output |
| Lua | `.lua` | `require` of a project module | exit code and output |
| Shell | `.sh` `.bash` | `source` / `.` of a project script | exit code and output |
| Elixir | `.ex` `.exs` | `alias`, `import`, `use`, `require` of a project module | exit code and output |

Function-level runs for more languages are planned; see
[Investigation runtimes](INVESTIGATION_RUNTIMES.md).

Readable documentation is indexed separately from the architecture canvas:

- `.md`, `.mdx`, `.txt`, `.rst`, `.adoc`

Binary media, PDFs, images, generated output, dependencies, and unknown formats are skipped. PDFs will remain unsupported until Ambio has a real text-extraction pipeline.

## Uninstall

1. **Disconnect your agents** - Settings → Agents → Remove Ambio from all
   agents. This removes only Ambio's entry and the workflow files it added.
2. **Delete Ambio's data** (optional) - Settings → Privacy & Data → Delete all
   Ambio data, or delete `~/.ambio` yourself while Ambio is closed.
3. **Remove the app:**
   - **macOS** - quit Ambio and drag it from Applications to the Trash.
   - **Windows** - Settings → Apps → Installed apps → Ambio → Uninstall.
   - **Linux** - if you enabled Desktop integration, remove it from Settings →
     Advanced, then delete the AppImage.
4. If you installed the `ambio` command, delete the `ambio` link it made (in
   `~/.local/bin`, `~/bin`, `/opt/homebrew/bin` or `/usr/local/bin`), or on
   Windows remove `%USERPROFILE%\.ambio\bin` from your PATH.

Your code is not touched by any of these steps.
