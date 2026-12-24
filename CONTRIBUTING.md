# Contributing

Thanks for wanting to help. Bug reports, ideas and pull requests are all
welcome.

## Reporting bugs

Open an issue with the **Bug report** template. The fastest way to include
what we need is **Copy diagnostics** at the bottom of the Ambio launcher; check what it
contains before pasting.

## Development setup

### Prerequisites

Every platform needs:

- Node.js - the version in [`.nvmrc`](.nvmrc). A version manager (`fnm`, `nvm`) will pick it up automatically.
- Go. Use the toolchain pinned in [CI](.github/workflows/ci.yml) for a build that matches the release environment.
- Git.
- CMake and a C++ toolchain for the bundled offline dictation engine.
- A C toolchain. `archd` uses CGO (`mattn/go-sqlite3`, `go-tree-sitter`), so it
  compiles native code.

Then, per platform:

- **macOS** - Xcode Command Line Tools (`xcode-select --install`) supply the
  clang that CGO and node-gyp need. Go via `brew install go`.
- **Linux** - `build-essential` (or your distribution's equivalent) and Go.
- **Windows** - MSYS2 installed at `C:\msys64`, providing the MinGW64 GCC toolchain. This one is not interchangeable: TDM-GCC produces broken
  binaries on Win11 26200. If MSYS2 lives elsewhere, point `AMBIO_MSYS2_BASH`
  at its `usr/bin/bash.exe`.
  Put its `mingw64/bin` directory on PATH when building dictation. The
  dictation build uses the first `gcc` on PATH (or `CC`) whose Windows headers
  are current enough for whisper.cpp, so an older TDM-GCC earlier on PATH is
  skipped; WinLibs (`winget install BrechtSanders.WinLibs.POSIX.UCRT`) works too.

### Install and run

```bash
git clone https://github.com/maxwmeadow/Ambio.git
cd Ambio
npm install
npm run dev
```

`npm run dev` runs `predev`, which builds the `archd` daemon before starting
Electron through electron-vite. The daemon is named `archd.exe` on Windows and
`archd` elsewhere; the build scripts and the Electron main process both follow
the host, so the same commands work everywhere.
The first build also fetches and verifies the dictation engine source and
speech models. Installed copies bundle those models for offline use.

To build the daemon directly:

```bash
npm run build:archd
```

## Before opening a pull request

Run the checks that cover what you changed:

```bash
npx tsc --noEmit        # types, everywhere
npm run test:renderer   # renderer, shared, Electron and MCP unit tests
npm run test:archd      # Go daemon
npm run test:mcp        # MCP end to end (builds archd)
npm run test:e2e        # Electron and Playwright
npm run test:chat       # integrated harness with a local test model service
npm run notices -- --check  # bundled dependency license notices
```

- Keep a pull request to one change. Say what it changes and why.
- Canvas behaviour is specified in
  [docs/CANVAS_BEHAVIOR_CONTRACT.md](docs/CANVAS_BEHAVIOR_CONTRACT.md); changes
  that alter observable behaviour should update it.
- Match the surrounding code: its naming, comment density and idiom.
- Add or update tests for behaviour you change.
- Add a line under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md) for
  anything a user would notice. It becomes the in-app "What's New".

## Packaging

```bash
npm run package
```

Artifacts land in `release/`. `prepackage` rebuilds the daemon first, and
electron-builder copies it into the application bundle through `extraResources`
so the packaged app can spawn it from `process.resourcesPath`.

A build only ever targets the host it runs on: the CGO daemon does not
cross-compile cleanly. Builds for every platform are produced
by [`.github/workflows/release.yml`](.github/workflows/release.yml), which
packages on Linux, Windows, and both Intel and Apple Silicon macOS runners.

## Troubleshooting

**`Cannot read properties of undefined (reading 'whenReady')` on `npm run dev`.**
Something in the environment has set `ELECTRON_RUN_AS_NODE=1`, which makes
Electron start as a plain Node process, leaving the `electron` module without
its APIs. VS Code's extension host sets it, so terminals and coding agents
launched from an extension can inherit it. Launch with `env -u
ELECTRON_RUN_AS_NODE npm run dev`, or use a terminal outside the editor.

## Finding something to work on

All planned work - features, bugs, ideas, decisions - is in
[WORK.md](WORK.md). Items marked ⬜ are open; ❓ items need a maintainer
decision first, so ask before building them. Found something new? Add it to the
*Inbox* at the bottom of WORK.md in your pull request, or open an issue.

## Where the docs are

| Doc | What it is |
|---|---|
| [WORK.md](WORK.md) | Everything still to do |
| [docs/PRODUCT.md](docs/PRODUCT.md) | What Ambio is and the rules it keeps |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Decisions made, with dates and reasons |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | How the code fits together |
| [docs/CANVAS_BEHAVIOR_CONTRACT.md](docs/CANVAS_BEHAVIOR_CONTRACT.md) | Canvas behaviour that must not regress |
| [docs/MCP_SURFACE.md](docs/MCP_SURFACE.md) | The tools agents see, and their budget |
| [docs/INBOX_PROTOCOL.md](docs/INBOX_PROTOCOL.md), [docs/SHEET_WORKFLOW.md](docs/SHEET_WORKFLOW.md) | Work orders and sheet comparison |
| [docs/INFRA.md](docs/INFRA.md), [docs/INVESTIGATIONS.md](docs/INVESTIGATIONS.md) | Infrastructure layer; debugging by experiment |
| [docs/testing/](docs/testing/) | Manual test scripts |
| [docs/history/](docs/history/) | Superseded plans, kept for their reasoning |

## License and contributor agreement

Ambio is licensed under the [Mozilla Public License 2.0](LICENSE). Before your first
contribution is merged, a bot will ask you on the pull request to accept the
[Contributor License Agreement](CLA.md) by posting one comment. You keep the
copyright in your work; the agreement lets the project also offer Ambio under
other terms (for example a commercial license alongside paid services), which is
how it stays open and sustainable.
