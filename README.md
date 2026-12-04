<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="src/renderer/assets/branding/wordmark-reversed.svg" />
    <img src="src/renderer/assets/branding/wordmark.svg" alt="Ambio" width="220" />
  </picture>

  <h1>A live architecture map you can edit with your coding agents</h1>

  <p>Open a codebase, draw a change, and hand it to your agent.<br />
  Review what the agent proposes and compare the code with the plan.</p>

  <p>
    <a href="https://github.com/maxwmeadow/Ambio/releases"><img alt="Download Ambio from GitHub Releases" src="https://img.shields.io/badge/Download-Ambio-275d50?style=for-the-badge&amp;logo=github&amp;logoColor=white" /></a>
  </p>

  <p>
    <a href="#quick-start">Quick start</a>
    &nbsp;&nbsp;|&nbsp;&nbsp;
    <a href="docs/GETTING_STARTED.md">Desktop guide</a>
    &nbsp;&nbsp;|&nbsp;&nbsp;
    <a href="LICENSE">MPL-2.0</a>
  </p>
</div>

[![Ambio zooming from its colored systems down to files, then sketching a new system on a sheet](docs/media/ambio-hero.webp)](docs/media/ambio-demo.mp4?raw=true)

[**Watch the launch film (1:14)**](docs/media/ambio-demo.mp4?raw=true).
Follow a change in Ambio's own repository: the agent maps the code, you sketch a
new system on a sheet, the agent plans it and builds it, and you review the
result as architecture and code. The agent activity is staged for the demo.

## Download

Choose your desktop build on [GitHub Releases](https://github.com/maxwmeadow/Ambio/releases).

| Platform | Build |
| --- | --- |
| **macOS** | DMG for Apple Silicon or Intel |
| **Windows** | EXE installer for x64 |
| **Linux** | AppImage for x64 |

Ambio bundles its runtime.

> [!WARNING]
> **Ambio is not code-signed yet.** Until signing certificates are paid for,
> macOS and Windows will treat the app as untrusted and may warn that it is
> malware or from an unidentified developer. This is expected, and you will
> need to click through the warning once:
>
> - **macOS:** if Gatekeeper blocks the app, open **System Settings → Privacy
>   & Security** and choose **Open Anyway**, or right-click Ambio in
>   Applications and choose **Open**.
> - **Windows:** when SmartScreen says "Windows protected your PC", choose
>   **More info**, then **Run anyway**. Your browser may also ask you to keep
>   the download.
>
> Only download Ambio from [GitHub Releases](https://github.com/maxwmeadow/Ambio/releases).
> See the [platform-specific install steps](docs/GETTING_STARTED.md#install).

## Quick start

1. **Try Harbor.** On first launch, Ambio opens a sample codebase. Take the
   guided tour to explore the map, try an agent turn and approve a proposal.
   You can return through **Help → Getting Started**.
2. **Map your project.** Choose **File → Open Folder**, review what to index
   and pick an agent to map it. Approve the proposed systems and file
   placement to put them on the live map.
3. **Plan a change.** Open a sheet, draw the architecture you want and send
   it as a work order. Agents can also draw a plan for you to review.

Ambio can run Claude Code, Codex and GitHub Copilot CLI from **Message Agent**.
Use **Settings → Agents** to connect external clients such as Cursor, Windsurf
or Zed through MCP. See [agent setup and supported clients](docs/GETTING_STARTED.md#map-your-first-project).

## The workflow

- **Explore the Floor.** Systems group source files by responsibility.
  The map updates as code changes. Zoom in to inspect files and open their
  source.
- **Draw on a sheet.** Sketch a new system, move a responsibility or change a
  dependency. Send the sheet to an agent, or approve an agent's proposal
  before it builds.
- **Check what was built.** Compare the built structure with the sheet. Open
  **Review Changes** to see changes to systems and dependencies, with the
  source diff within reach.

| A sheet proposes a default color policy for mapping. | Review Changes shows the commit that added it. |
| --- | --- |
| [![Automatic system colors sheet with the Root color policy proposal open for review](docs/media/ambio-sheet.webp)](docs/media/ambio-sheet.webp) | [![Review Changes on the Floor with the Color root systems when mapping commit listed](docs/media/ambio-review.webp)](docs/media/ambio-review.webp) |

## Project and community

Ambio indexes your code and stores maps on your computer. It collects no
analytics. Cloud-backed agents may send project context to their providers.
See the [privacy policy](PRIVACY.md) and [security policy](SECURITY.md).

- [Desktop guide](docs/GETTING_STARTED.md) for setup, agent support, language coverage and uninstalling
- [Changelog](CHANGELOG.md) and [roadmap](WORK.md) for shipped and planned work
- [Issues](https://github.com/maxwmeadow/Ambio/issues) for bugs and feature requests
- [Contributing](CONTRIBUTING.md#development-setup) and [architecture](docs/ARCHITECTURE.md) for building Ambio

[![Continuous integration](https://github.com/maxwmeadow/Ambio/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/maxwmeadow/Ambio/actions/workflows/ci.yml)

Ambio is open source under the [Mozilla Public License 2.0](LICENSE).
Contributions are covered by the [contributor agreement](CLA.md).
