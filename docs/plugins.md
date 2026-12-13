# Writing a plugin

A guide for adding a language or a test runner to Evidry. Read it with [the spec](spec.md), section 13, and [the glossary](../GLOSSARY.md) beside you.

## The idea

Plugins report facts; the core decides what they mean. A plugin never judges a test, never calls a model and never writes into the user's folders. It is asked a question ("which functions are here?", "what did these tests do?") and answers it in the shapes of [`src/plugins/types.ts`](../src/plugins/types.ts).

There are two kinds, and they meet only through those shapes.

| Kind | Interface | Built in | Answers |
| --- | --- | --- | --- |
| Language | `LanguagePlugin` | `javascript` (also TypeScript), `python` | Which projects exist, which functions, what a function depends on, where a new test file goes, which planted bugs a test catches |
| Test runner | `TestRunnerPlugin` | `vitest`, `jest`, `pytest` | What each test did, and which lines ran |

A project in `evidry.yaml` names one of each: `language: typescript`, `test_runner: vitest`. All plugins are built in and the boundary is internal; nothing is loaded from outside. Publishing plugins on their own is on the [roadmap](roadmap.md), not in the first release.

## What a plugin is given

Every call that runs code gets a `Session` ([`src/plugins/session.ts`](../src/plugins/session.ts)). It holds one project inside a temporary copy of the repository.

- `session.dir` is the project folder in the copy. Read and change files there, nowhere else.
- `session.run({ command, args, env, timeoutSeconds, outputs })` starts a process. **It is the only way a plugin starts code.** It goes through the safe runner (spec section 11), which applies the user's `isolation` setting, so the same plugin runs on the machine or in a container without knowing which. `outputs` names result files to read back after a run; they are deleted before it, so an old result is never read as a new one.
- `session.node` and `session.python` are the interpreters to hand the runner. Do not assume `node` or `python` is on the path.
- `session.contained` is true when tests run in a container, where installed packages are not in the copy.

The functions of a language plugin that only read source (`detect`, `functions`, `context`, `testFile`) get a folder, not a session. They run on the user's checkout or the copy and must change nothing.

Paths you return are relative to the project folder and use forward slashes, on every system.

## A test runner plugin

One method: `run(session, request)`. It runs tests in the copy and returns a `TestRunReport`.

```ts
export const myRunner: TestRunnerPlugin = {
  runner: 'jest',
  async run(session, request = {}) {
    const result = await session.run({
      command: session.node,
      args: [/* the runner, the files asked for, a machine-readable reporter */],
      timeoutSeconds: request.timeoutSeconds,
      outputs: ['.my-result.json'],
    });
    // read .my-result.json from session.dir and turn it into a TestRunReport
  },
};
```

What the core relies on:

- **Outcomes.** Each test is `passed`, `failed`, `error`, `timeout` or `skipped`. `failed` is only for the test body: a wrong expectation, or an exception from the code under test, with `failure.assertion` true when an expectation did not hold. A failure in setup or teardown is `error`, because it says nothing about the code. One test over its own time limit is `timeout`. This difference decides whether a test "caught a bug", so get it right before anything else.
- **Whole-run results.** `status` is `completed`, `timeout` or `crashed`. When the run as a whole gives no result, `tests` is empty. A test file that cannot load (a syntax error, a missing import) goes in `loadErrors`, not in `tests`.
- **Stable ids.** A test's `id` is the same from run to run and unique in the project. The core remembers tests by it.
- **Coverage.** When `request.coverage` is set, `coverage` maps each source file to the lines that ran and the lines that could run and did not. Both Vitest and Jest read Istanbul's JSON through `readIstanbulCoverage` in [`src/plugins/istanbul.ts`](../src/plugins/istanbul.ts); reuse it if your runner can write that format.
- **Only the files asked for.** `request.files`, when given, is exactly what runs. When left out, run all of the project's tests.
- **Machine-readable output.** Take results from a reporter that writes a file, not from the console text. Runner-side helper files live in [`runtime/`](../runtime) and are copied into the copy, into a folder of their own (Jest uses `.evidry-jest`), never into the user's project.

## A language plugin

Five methods and two fields.

```ts
export const myLanguage: LanguagePlugin = {
  languages: ['python'],
  commentPrefix: '#',
  detect(repository) { /* the projects found, as { path, language, test_runner } */ },
  functions(projectDir, files) { /* SourceFunction[]: name, first line, last line */ },
  context(projectDir, target) { /* files a function imports, and tests that use it */ },
  testFile(projectDir, sourceFile) { /* a new file name that does not exist yet */ },
  plantBugs(session, runner, request) { /* a MutationReport */ },
};
```

- **`detect`** finds projects in a repository. Look for the language's own marks (a manifest, a config file) and return the test runner you can see in use. Skip what you cannot read rather than failing.
- **`functions`** lists every testable function with its first and last line. Names are unique in a file (`price`, `Cart.add`). The core works out which functions a branch changed from these lines, so they must be exact.
- **`context`** returns the files closely related to a function: what it imports, and tests that use it. Not the function's own file.
- **`testFile`** returns where Evidry's tests for a source file go. The name contains `evidry`, the file does not exist yet, and asking again after it exists gives another name. Evidry never edits a test that is already there.
- **`commentPrefix`** is how a comment starts, for the `evidry:` markers in generated test files.
- **`plantBugs`** changes the source in the copy one bug at a time, runs the given tests, restores the copy afterwards, and says which tests noticed each bug. The report is the StrykerJS format (`MutationReport`), whatever produced it: a `Killed` bug names the tests that caught it in `killedBy`, using the same ids the runner reports. The core never reads anything language-specific. JavaScript uses StrykerJS itself ([`src/plugins/javascript/stryker.ts`](../src/plugins/javascript/stryker.ts)); Python plants bugs with its own code ([`src/plugins/python/plant.ts`](../src/plugins/python/plant.ts)) and writes the same report.

If the language needs a parser that only its own tooling has, do what the Python plugin does: a small script in that language, run through the safe runner, that prints what the TypeScript side asks for ([`src/plugins/python/project.ts`](../src/plugins/python/project.ts)).

## Tools you bring

Anything a plugin needs that the user did not install (StrykerJS, the coverage package) is installed once into Evidry's own cache and attached to the temporary copy. Use [`src/plugins/tools.ts`](../src/plugins/tools.ts): `cacheFolder`, `modulesWith` and `publish`, which lets two runs install at the same time without breaking each other. Nothing is written into the user's folders, and a run must work again after an install was interrupted.

## Wiring it in

Adding a **test runner** for a language that already exists:

1. Write the plugin in `src/plugins/<name>/index.ts`.
2. Add its name to the runner list for its languages in `RUNNERS` in [`src/settings.ts`](../src/settings.ts), and to the two `z.enum` lists beside it.
3. Add it to `pluginsFor` in [`src/plugins/registry.ts`](../src/plugins/registry.ts).
4. Teach the language plugin's `detect` to see it.

Adding a **language** also needs:

1. The same `z.enum` and `RUNNERS` entries.
2. A branch in `pluginsFor`.
3. Its dependency install for the container image, in [`src/runner/image.ts`](../src/runner/image.ts), which today knows npm and Python lock files. A missing or loose lock file must stop with a message that says what to commit.
4. A hint in the test-writing prompt about how tests of that language are named, as `generationPrompt` in [`src/unit/index.ts`](../src/unit/index.ts) does for pytest.
5. A sample project (below).

The core makes no other choice by language. If you find yourself adding another `if (language === ...)` in the core, the plugin boundary is probably missing something; raise it in an issue first.

## The shared checks

Every plugin passes one set of checks against a sample project: [`test/plugins/checks.ts`](../test/plugins/checks.ts). A plugin is not finished until it does.

`runnerChecks` covers the points above: each of the sample's tests with stable ids; only the files asked for, and a failed expectation called a failure; a file that cannot load as a load error; a failure in setup as an error; one test over its own time limit as a timeout; a run over the time limit as a timeout; the source in the copy as it is now; coverage; and the repository never changed.

`languageChecks(runner)` covers detection, functions with their lines, context, a new test file name, planted bugs with who caught them, a weak test credited with fewer bugs than a strong one, the limit per function, and the repository never changed while planting.

To run them against a plugin you give a **fixture**, which says what the sample holds and supplies short test files in your language:

- where the sample is, its project entry, its existing tests by name and expected result (read from `samples/expected/<name>.yaml`), its source file, the functions you must find with their first and last lines, a target function and the files its context must include;
- test files written in the language of the plugin: two tests where one passes and one fails, a syntax error, a failing setup, a loop that never ends, a test that hangs under its own limit (leave it out if the runner has none), tests that check the target closely, one that hardly checks at all;
- one edit to the source that makes the close tests fail.

The existing fixtures are the best template: [`test/plugins/vitest/fixture.ts`](../test/plugins/vitest/fixture.ts), [`jest/fixture.ts`](../test/plugins/jest/fixture.ts) and [`pytest/fixture.ts`](../test/plugins/pytest/fixture.ts). Next to each is a `checks.ts` that builds a session on a fresh copy for each check, a `local.test.ts` that runs it without a container, and a `*.container.test.ts` that runs it in one.

A new language needs a **sample project** in `samples/repo/`, with its expected results in `samples/expected/`, as described in [`samples/README.md`](../samples/README.md): rules the code obeys and breaks, a vague statement, a conflicting pair, and sound, weak, flaky and failing tests. Its faults are deliberate. Do not fix them.

### A worked example

[`test/plugins/stub/plugins.ts`](../test/plugins/stub/plugins.ts) is a small, real runner and language plugin for plain JavaScript, about 200 lines, written to show the minimum. It runs tests through an 80-line shim, reads Node's own V8 coverage, finds functions with a regular expression and plants bugs by swapping operators. [`test/plugins/stub.test.ts`](../test/plugins/stub.test.ts) runs the shared checks against it, and then breaks it on purpose, several ways, to show that the checks fail when a plugin is wrong. Copy it when you start.

## Running your checks

```sh
npm run check            # lint, types, tests, build, licences
npm run check:samples    # the plugin checks against the sample projects, without a container
```

Install the samples' own dependencies first, as [`samples/README.md`](../samples/README.md) says. Set `EVIDRY_PYTHON` to use a particular Python.

To run the same checks in a container, which needs Docker:

```sh
EVIDRY_DOCKER_TESTS=1 npx vitest run container.test
```

On Windows PowerShell, set the variable first with `$env:EVIDRY_DOCKER_TESTS = '1'`. CI runs this on Linux; on Windows and macOS it is checked by hand.

Add your `local.test.ts` files to the list in [`scripts/check-samples.mjs`](../scripts/check-samples.mjs) so CI runs them on all three systems.

## Before you open a pull request

- The shared checks pass, with and without a container.
- Nothing starts code except through `session.run`; nothing writes outside `session.dir`; the repository is unchanged afterwards (the shared checks test this).
- Paths use forward slashes and the plugin works on Windows, macOS and Linux. Line endings in files you read may be either.
- A short "Settled while building" note in the spec if you made a decision a later reader would wonder about.
