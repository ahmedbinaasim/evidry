# T07: killing runaway tests

This is about running without a container (`isolation: none`). In a container, `docker kill` already removes everything (T06).

**Result: works on Windows and Linux. On macOS one deliberate case survives.**

| System | Method | Cases left with a survivor |
|---|---|---|
| Windows | Job object | 0 of 14 |
| Linux | Watchdog as subreaper | 0 of 15 |
| macOS | Watchdog | 1 of 15: a detached orphan that also cleared its environment |

Checked on Windows, macOS and Linux with Node 22 and 24 ([run 46676756717](https://github.com/ahmedbinaasim/evidry/actions/runs/46676756717)), and on one Windows 11 PC. Raw results are in `results/`.

## The cases

A child, a grandchild, an orphan, a detached process, a detached orphan (with and without Evidry's environment tag), one ignoring signals, one that keeps spawning, a busy loop, a run that passes but leaves a server behind, Python `multiprocessing`, a new Python session and Python orphans. On Linux and macOS also a detached system shell. "Alive" means still writing to a file after clean-up.

The Node `orphan` case does not produce an orphan on Windows, where the child dies with its Node parent. The Python orphan cases cover that.

## Simpler methods are not enough

| Method | Cases left with a survivor |
|---|---|
| Kill the started process only | 9 of 14 (Windows), 14 of 15 (Linux, macOS) |
| `taskkill /T /F` | 6 of 14 |
| Process group | 8 of 15 |
| Process group and sweep by environment tag | 1 of 15, but nothing is cleaned up if Evidry is killed |

## How it works

- **Windows** (`kill.mjs`, `launcher.mjs`): a job object with kill-on-close and no breakaway. A small launcher is put in the job before it starts the command, so nothing can start outside it.
- **Linux and macOS** (`watchdog.mjs`): a watchdog process starts the command in its own process group, with a tag in its environment, and holds a pipe to Evidry. When the command ends, the time limit passes or the pipe closes, it kills the group and everything carrying the tag. On Linux it is also a "child subreaper", so orphans are handed to it and found by parentage.

Both clean up after a normal exit too, pass the exit code through, and left nothing when the stand-in for Evidry was killed mid-run.

## Cost

An empty command, median of 15: about 50 to 70 ms extra on Windows, 25 to 85 ms on Linux and macOS, for the extra process. This is paid on every run, including every planted bug. One long-lived watchdog could reduce it; not tried.

## New dependency

`koffi` (MIT), to call the Windows and Linux system functions without compiling anything. About 3 MB installed per platform, with ready-made binaries; the licence check passes. Smart App Control on the local Windows PC let it load. macOS does not need it.

## What T12 must do

1. Run every test through the job object or the watchdog, also runs that are expected to pass.
2. Check that a normal exit returns at once. An early version waited for the full time limit because of how the watchdog read its pipe.
3. Say in the `isolation: none` warning that processes can escape on macOS.
4. Fail with a clear message if `koffi` cannot load, instead of silently using a weaker method.

## Not tried

- A real test runner (Vitest, Jest, pytest) with workers or a browser.
- A Mac with System Integrity Protection on. The hosted Macs may have it off, so whether the sweep sees the environment of system programs on a normal Mac is not known.
- Windows on ARM, 32-bit systems, Alpine or other musl Linux.
- Processes started through a service or scheduler (WMI, Task Scheduler, `systemd`, `launchd`), which are outside any of these methods.
- A test that deliberately kills the watchdog.
- Memory limits without a container.
