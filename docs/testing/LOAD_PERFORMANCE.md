# Ambio load performance

Measured on November 30, 2026, using the production renderer in Electron on
Windows 11 build 26200 with a Core i7-13700H. The control was `b4066768`.
Each timed app launch used a fresh profile with 80 recent entries. One project
had a saved map of 512 TypeScript files. Both builds attached to an already
listening daemon when measuring a saved map. Five runs per build alternated
the build order. Times are elapsed from starting Electron.

| Milestone | Control median | Updated median |
| --- | ---: | ---: |
| Window visible on launcher start | 1.14 s | 0.96 s |
| Saved project row usable in the launcher | 1.28 s | 1.13 s |
| Map populated after opening from the launcher | 1.92 s | 1.75 s |
| Workbench visible when resuming | 1.49 s | 1.29 s |
| Map populated when resuming | 1.92 s | 1.69 s |
| Electron working set after opening from the launcher | 522 MiB | 494 MiB |

The Map measurements include switching from Code to Map and waiting for
Unsorted to show all 512 files. The working set is the sum reported by
Electron for its own processes. Launcher metadata tests separately verify
that closed maps leave no retained database connection in the daemon.

The launcher entry bundle dropped from 10.00 MB to 3.86 MB. The startup
Playwright spec checks a 4.5 MB ceiling across its loaded JavaScript and
checks that source-editor chunks are deferred. It also exercises a real
project open with the daemon's preferred API port occupied.

Each saved-map trial made one HTTP snapshot request in both builds. A
single first-index trial made nine baseline requests in the control and two
in the updated build. Its elapsed time was noisy, so the table uses repeated
saved-map measurements. Timing on macOS and Linux and load behavior at larger
map sizes are open under the canvas scalability work in WORK.md.
