# T03 result: attach StrykerJS and coverage from outside

**Result: works, with conditions.** StrykerJS and coverage were attached to small Vitest and Jest projects without changing `package.json` or the lock file, and gave per-test results. "From outside" cannot mean "from a folder outside the project" for Vitest: the tools have to sit inside the temporary copy's `node_modules`.

This is throwaway code. This branch is never merged.

## What was run

- Windows, macOS and Linux (GitHub-hosted), Node 22 and 24. Also one local Windows 11 PC with Node 24.
- Vitest 4.1.12 and 5.1.2 (TypeScript, ES modules). Jest 29.7.0 and 30.5.2 (JavaScript, CommonJS).
- StrykerJS 10.1.1. Projects installed with npm 11 or pnpm 10.34.1.
- Each sample: 2 source-level functions under test plus 1 uncovered one, 2 test files, 5 tests.

All six hosted jobs gave the same table: [run 46171570106](https://github.com/ahmedbinaasim/evidry/actions/runs/46171570106), with the raw results in [results/](results/). Run it again with `node research/t03/run.mjs`.

## The method that worked

1. Install the pinned tools into a cache folder of their own with `npm install --legacy-peer-deps`, which leaves the test runner out.
2. Copy that `node_modules` to `<copy of project>/node_modules/.evidry/node_modules`. The tools then find the project's own Vitest or Jest.
3. Run `.evidry/node_modules/@stryker-mutator/core/bin/stryker.js run <config>` with the project as working directory, a config file Evidry writes, and the runner plugin named by absolute path.
4. Vitest coverage only: link `node_modules/@vitest/coverage-v8` to the copy in `.evidry` (a directory junction on Windows, no admin rights needed). Jest coverage is built in and needs nothing.

The link and `.evidry` are changes to the installed `node_modules` of the copy. No manifest changes.

## Per-test results obtained

From Stryker's JSON report, with `coverageAnalysis: perTest` and `disableBail: true`:

- every test by file and name;
- for each planted bug: status, the tests that ran it (`coveredBy`) and every test that caught it (`killedBy`).

From the project's own runner (`--reporter=json` or `--json`): pass or fail for each test.

Checked independently: each planted bug was applied by hand and the project's tests run again. In every case checked, the failing tests were exactly the ones Stryker named (17 of 17 for Vitest, 18 of 18 for Jest), with no differences.

**Not obtained:** line or branch coverage for each test. Neither coverage tool reports it. What exists per test is which planted bugs it ran. Coverage of the whole run (lines, branches, functions) works.

## Attaching: what works and what does not

| Way of attaching | Vitest | Jest |
|---|---|---|
| Tools in a folder outside the project | Fails: the runner plugin cannot load `vitest` | Worked with npm |
| Tools nested in the copy's `node_modules` (above) | Works, npm and pnpm | Works with npm; pnpm needs the fix below |
| `npm install --no-save` into the copy | Works with npm; crashes on a pnpm project | Same |

## Limits

1. **Vitest coverage needs the link.** Asking for the `v8` provider fails with a missing dependency. Pointing `customProviderModule` at the cached copy by absolute path also fails: Vitest still imports the package by name. It writes a report showing 0 lines covered while exiting with an error, so the exit code must be checked.
2. **The coverage package must be the same version as the project's Vitest.** With 5.1.2 against Vitest 4.1.12, coverage failed with a mixed-versions warning. Evidry cannot ship one pinned coverage version; it has to fetch the one matching each project. This changes the wording of spec section 14.
3. **Jest with pnpm.** Stryker looks for `jest-environment-node` in the project's top-level `node_modules`, where pnpm does not put it. Naming the project's own copy by absolute path (`jest.config.testEnvironment`) fixed it, replay 18 of 18. Only the `node` environment was tried.
4. **A Jest test file that picks its environment in a comment** (`@jest-environment node`) stops the run: "Missing coverage results". With `coverageAnalysis: off` the run completes and `killedBy` is still right (replay 18 of 18), but there is no `coveredBy`, "no coverage" mutants show as "survived", and every test runs against every planted bug. Stryker's documented alternative is to edit the comment, which Evidry must not do.
5. **Mutants that only run when the module loads** are marked `static` with an empty `coveredBy`; `killedBy` is still filled in.
6. **Test names differ by version.** Vitest 5 joins `describe` names with ` > `; Vitest 4 and Jest use a space. Matching Stryker's names to the runner's needs to allow for that.
7. **A failed Stryker run leaves `.stryker-tmp` in the project.** Harmless in a temporary copy.
8. **npm 10, bundled with Node 22,** crashed installing the Vitest 4.1.12 sample itself ("Cannot read properties of null"), before anything was attached. The samples were set up with npm 11. Anything Evidry installs with the user's npm can hit this.

## Not tested

- Yarn, workspaces and monorepos, hoisted or nested.
- jsdom, happy-dom, browser mode, custom environments, `ts-jest`, `babel-jest` with TypeScript, Jest with ES modules, `jest-jasmine2`.
- Projects that already have StrykerJS or a coverage package.
- Containers, and installing with no network.
- Anything large. This says nothing about speed or reliability at real size.
- The open StrykerJS Vitest reports in spec section 17. None showed up here (no wrong "survived", no wrong "no coverage", no hang on Windows), but samples this small are weak evidence. The Vitest 5 debug-logging crash was not tried.

## For the spec

The first assumption in section 17 holds for these samples. Two points should be noted where the decision is recorded: tools are placed inside the temporary copy rather than only in Evidry's cache or image, and the Vitest coverage package version follows the project.

Windows Smart App Control was on (enforcing) on the local PC and blocked nothing here. That covers only the native files these package versions load. No security setting was changed.
