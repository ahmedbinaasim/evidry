# T06 result: one container image from lock files, tests with no network

**Result: works on Linux. Not done: Windows and macOS have not been tried, so T06 stays open.**

A mixed repository with npm, uv, Poetry and `requirements.txt` projects, locked on a Windows PC, was built into one image. Its tests then ran with no network, from a copy put into the container.

This is throwaway code. This branch is never merged.

## What was run

- GitHub-hosted Linux, x64 (Docker 29.4.2) and arm64 (Docker 28.0.4): 41 of 41 checks passed on both ([run 46481846189](https://github.com/ahmedbinaasim/evidry/actions/runs/46481846189), raw results in [results/](results/)).
- The [fixture](fixture/): an npm workspace (TypeScript, Vitest 5.1.2, esbuild, a local package), and three Python projects on 3.13 (uv, `src` layout), 3.12 (Poetry) and 3.11 (hashed `requirements.txt`).
- Lock files written on Windows 11 with npm 11.17.0, uv 0.13.10 and Poetry 2.5.2.

Run it again with `node research/t06/run.mjs`. `--plan` prints the Dockerfile and needs no Docker.

## The method that worked

[evimage.mjs](evimage.mjs):

1. Find lock files. A `package.json` or `pyproject.toml` without one, or an unpinned `requirements.txt`, stops with a message naming it.
2. One image: `node:24.19.0-bookworm-slim` plus `uv`. uv fetches each Python version.
3. npm: copy only the manifests and the lock file, then `npm ci` into `/work`.
4. Python: one virtual environment per project, outside `/work`. Copy the project, install from the lock file (editable), then delete the copied source.
5. Name the image by a hash of the manifests, lock files and recipe, so a source change does not rebuild it.
6. For each run: `docker create --network none` with a memory limit, `docker cp` the copy into `/work`, start, `docker cp` results out, remove.
7. An entry script gives the copied files to an unprivileged user and then drops root.

`docker cp` means nothing of the user's disk is mounted, and `node_modules` inside the image is not hidden by a mount.

## Checked

| Need | Outcome |
|---|---|
| Tests of all four projects with no network | Pass |
| Changed, added and deleted files in the copy | All take effect, including a workspace package |
| Coverage and result files, fetched afterwards | Obtained for Vitest and all three pytest projects |
| Network | Blocked by address and by name, from Node and Python. Loopback works |
| `.env`, `.env.local`, `.key` files and a host variable | Not in the container or the image |
| User | uid 1000, can write in the copy |
| Writing back to the repository | None |
| Memory limit | Killed with exit 137 |
| Time limit | Container and its processes gone, including one started with `setsid` |
| Refused with a reason | No lock file, unpinned requirements, stale npm, uv and Poetry locks, `pywin32` from a Windows freeze, a package needing a compiler |

## Measured

On hosted machines, for a very small sample. Real projects will be slower and larger.

| | x64 | arm64 |
|---|---|---|
| First build | 37 s | 25 s |
| Rebuild after changing the last project's lock file | 11 s | 6 s |
| Start, copy in and remove, running nothing | 0.25 s | 0.17 s |
| Vitest run, whole container | 1.3 s | 1.1 s |
| pytest run, whole container | 0.7 to 1.0 s | 0.7 to 0.9 s |
| Image size reported by Docker | 343 MB | 865 MB |

The two sizes are the same recipe. The likely reason for the gap is that the two Docker versions count size differently; this was not checked.

The per-run cost matters: it is paid for every planted bug unless one container is reused.

## Limits

1. **No compiler or system libraries.** A dependency without a ready-made Linux build fails. The user needs their own image, or Evidry's needs build tools.
2. **Requirements frozen on Windows can fail** (`pywin32`). A universal lock (`uv.lock`, or `uv pip compile --universal`) does not have this problem.
3. **The build runs dependency install scripts as root with network access.** The test run does not.
4. **The image keeps Python package source in an earlier layer**, though it is not visible in the container. Such an image should not be pushed anywhere.
5. **Not everything is pinned by lock files:** `pytest-cov`, Poetry, the transitive dependencies of `@vitest/coverage-v8`, and the base images (by tag, not digest).
6. **Excluded files are matched by name only here** (`.env*`, `*.pem`, `*.key`). The real build context must follow the `exclude` setting too.
7. **A time limit needs `docker kill`.** Stopping the `docker start` client alone is not relied on.

## Not tried

- **Windows and macOS** (see below).
- pnpm, Yarn, Pipfile, `pylock.toml`, Jest in a container, StrykerJS in a container.
- Private registries (`.npmrc`, index credentials), `file:` packages outside the workspace, packages with a `prepare` build step, Git dependencies.
- Flat-layout setuptools projects, where a new top-level module may not be seen by an editable install.
- Choosing the Node version from the project; it was fixed.
- Anything large.

## Windows and macOS

**By hand: not done.** The local Windows PC has neither Docker nor WSL, nothing was installed, and no Mac was available. Only `--plan` was run on Windows. The arm64 Linux run shows the lock files resolve for the architecture an Apple silicon Mac uses, which is not the same as trying a Mac.

**Hosted machines cannot stand in:** `macos-latest` and `macos-15-intel` have no `docker` command; `windows-latest` has one but no engine answered, and starting a Windows container engine would not run Linux images. This supports the assumption in spec section 17.

### What is left

On a Windows PC and on a Mac, each with Docker Desktop running and Node 22 or newer:

```sh
git clone --branch research/t06-container-images https://github.com/ahmedbinaasim/evidry
cd evidry
node research/t06/run.mjs
```

It needs no `npm install`. It writes `research/t06/results/<system>.json`. All checks passing on both closes T06; a failure reopens ADR 0004's method for that system.

## For the spec

The assumption in section 17 that a usable image can be built from real lock files, including mixed repositories, holds **on Linux for this sample**. Worth recording when T12 is built:

- which lock files count: `package-lock.json`, `uv.lock`, `poetry.lock`, pinned `requirements.txt`;
- that some projects will need their own image (limits 1 and 2).

## Seen on the way

Windows Smart App Control blocked the Python 3.13 that `uv` downloaded on the local PC ("An Application Control policy has blocked this file"). This did not affect the container. It may affect people who run Python tests there with `isolation: none` and a uv-managed Python. No security setting was changed.
