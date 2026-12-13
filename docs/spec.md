# Evidry first release: build spec

**Status:** accepted by the owner.

This brings together the decisions on the [planning map](https://github.com/ahmedbinaasim/evidry/issues/1). Words are used as defined in the [glossary](../GLOSSARY.md). Reasons for the less obvious choices are in [adr/](adr/). The [roadmap](roadmap.md) says what comes after, and the [build tasks](build-tasks.md) say in what order to build.

Nothing described here has been built or run. Statements about other tools come from their documentation. Points marked **[C1]**, **[C2]** and so on were filled in while writing this spec; they are listed [at the end](#choices-made-while-writing) and were accepted with it.

## 1. What it is

Evidry is an open-source (MIT) command-line tool that writes unit tests and QA cases from code and written requirements, and shows the evidence for each one. No test is presented as good because a model wrote it.

It succeeds when a developer or small team installs it and uses it on a real repository they care about.

Evidry never edits source code, never weakens an assertion, and never fixes bugs.

## 2. Supported

| | First release |
|---|---|
| Languages | TypeScript, JavaScript, Python, also mixed in one repository |
| Test runners | Vitest, Jest, pytest: current and previous major version; others get a warning and are still tried |
| Systems | Windows, macOS and Linux natively, without WSL for Evidry itself |
| Runtimes | Node 22 or newer; Python 3.11 or newer for Python projects |
| Code under `unit` | Functions and modules testable without a browser or device (no React or React Native components) |

## 3. Commands

| Command | Does |
|---|---|
| `evidry init` | Detects projects, languages, test runners and an available model key, then writes `evidry.yaml` for the user to edit. Nothing else. |
| `evidry qa <file>...` | Proposes rules and open questions from requirements and writes QA cases. |
| `evidry unit <path>...` | Generates and verifies unit tests for files or folders. A path is required; `.` means everything. `--feature <name>` limits the rules used. |
| `evidry diff <branch>` | The same as `unit`, only for functions the current branch changed. **[C1]** |
| `evidry report` | Re-runs linked tests and reports rule states. No model calls. |

Common to commands that call a model: `--dry-run` lists the files that would be sent and an estimated cost without calling a model. Later requests depend on model replies and cannot be shown exactly.

Terminal output is a short summary. Reasons go in files.

Settled while building `init` ([T21](https://github.com/ahmedbinaasim/evidry/issues/43)):

- `evidry.yaml` is written at the top of the Git repository, or in the current folder outside one. If one is already there, here or above, `init` leaves it and exits 2, as it does when no project is found.
- The model is the first of Anthropic, OpenAI and Google whose usual key variable is set, with an inexpensive model of that provider; only whether the variable is set is looked at. With none set, the model is written as a comment. `isolation` and `spend_limit_usd` are shown as comments, so the defaults apply.

**Exit codes [C2]:** `0` nothing needs the user; `1` there are findings that need the user (suspected bugs, unexplained or unjudged failures, rule conflicts); `2` Evidry could not do its job.

## 4. Files in the user's repository

```text
evidry.yaml                 committed   all settings, no secrets
evidry/
  rules/<feature>.md        committed   edited by people
  cases/<feature>.md        committed   edited by people
  held/                     committed   failing generated tests
  state/<feature>.json      committed   Evidry's memory
  local/                    ignored     consent, request logs, latest results
  report.md                 ignored     rebuilt by `report`
  .gitignore                committed   ignores local/ and report.md  [C3]
```

A repository mixing languages has one `evidry.yaml`, one set of rules and one combined report.

Generated tests go in Evidry's own files beside the user's, in the project's framework and style (`cart.evidry.test.ts`, `test_pricing_evidry.py`). Evidry never adds to a file a person wrote.

Evidry only adds tests. It never edits or deletes an existing test, including its own. After a deliberate behaviour change the user deletes the outdated test and a later run writes a replacement.

Tests carry their rule ID, or the marker that they only record what the code does now:

```ts
// evidry: CHK-1
// evidry: records current behaviour
```

Python uses `# evidry:`. A person can add these markers by hand.

## 5. Rules

A rule is one testable statement of how the system must behave. It comes only from intent a person wrote down, never from the code ([ADR 0001](adr/0001-rules-are-never-inferred-from-code.md)). It names nothing in the code.

**Sources:** local Markdown or plain text requirement files, and rules typed by hand.

**Format:**

```markdown
# Checkout rules

## CHK-4: Discounts are capped at 100%
Status: approved
Source: docs/checkout.md, "Discounts"

A discount never reduces the total below zero, whatever percentage is entered.

## Open questions

- "Large orders ship faster": how large, how much faster?
```

- **Status** is `proposed`, `approved` or `retired`. A person approves by editing the line. Only an approved rule can be grounds for a suspected bug.
- **IDs** are a feature prefix and a sequence, never renumbered or reused. The model suggests the feature name and prefix; the user may change them before approving. Numbering already in a requirement is recorded in `Source`.
- **Rewording** an approved rule by hand keeps it approved and makes its tests and cases stale. A change into something unrelated retires the rule and issues a new ID.
- **Changed requirement documents** never overwrite an approved rule. A `> **Proposed change**` block is added under it; the old wording stays in force until the person replaces it or deletes the block.
- **Open questions:** a statement too vague to test, or one whose expected outcome is not stated, is listed as a question, not turned into a rule or case.
- **Checked by a person:** adding `Checked: name, date` under a rule marks it confirmed. The mark lapses if the rule wording, or the linked test or case, changes.
- **Conflicts:** both rules are flagged and neither can raise a suspected bug until one changes. Detection relies on the model and will miss some.
- **Retired rules:** their tests and cases are listed in the report and never deleted. They stop counting and cannot accuse the code.

### Rule states and flags

| State | Meaning |
|---|---|
| Confirmed | A linked test passes and fails when the rule is deliberately broken, or a person checked |
| Linked | A test or case claims the rule |
| Contradicted | An approved rule with a suspected bug against it |
| Not approved | Proposed |
| Retired | No longer applies |
| Untested | Approved with nothing linked **[C4]** |

Flags shown alongside: stale, code changed since, in conflict, manual cases only.

## 6. `qa`

One run proposes rules, raises open questions and writes cases. Cases for unapproved rules are labelled as depending on them.

A case has: an ID (`CASE-7`) **[C5]**, title, rule IDs, `Status`, preconditions, numbered steps with concrete data, expected result, and type (normal, boundary or invalid input). Output is Markdown only.

A case is kept only when it names a rule, has concrete data and an observable expected result, passes a second model check against its rule, and is not a duplicate (same rule, same kind of condition, same expected outcome, compared with cases already in Evidry's files). Dropped cases are listed with reasons.

Every case is proposed until a person approves it. Approved or hand-edited cases are never rewritten or deleted. When a rule's wording changes, its cases are marked stale and replacements are proposed beside them.

How cases are written: rules go to the model 12 at a time, at most four new cases are kept for a rule, and a rule that already has a current case (approved, hand-written or proposed) gets no more. Rules in conflict or retired get none, and the run says so. Evidry rejects placeholders and empty parts itself; the check model then judges the three points (it tests its rule, has concrete data, has an observable result), and a case it did not judge is not kept. Repeats are looked for among the new cases and the cases in the same feature file; a case marked stale is not compared. Cases written by hand are adopted into state as they stand.

A case never confirms a rule on its own. Manual test runs and their results are not tracked.

### Shapes of the rules and cases files

Settled while building the readers and writers ([T10](https://github.com/ahmedbinaasim/evidry/issues/32)):

```markdown
## CASE-7: Discount above 100 percent is capped
Rules: CHK-4
Status: proposed
Type: boundary
Depends on: CHK-9

Preconditions:
- A cart with one item priced 1000 cents.

Steps:
1. Apply a discount code worth 150 percent.
2. Open the payment page.

Expected: The total shown is 0 cents.
```

- A rule that contradicts another has a line `Conflicts: CHK-5, CHK-9` under its `Status`. `Depends on` lists the unapproved rules a case was written against.
- A `Status` that is not `proposed`, `approved` or `retired` (a typo) stops Evidry, as do merge conflict markers and an ID used twice, in one file or in two. A rule without a `Status` counts as proposed, with a warning.
- Anything else in the files, such as notes, other sections and spacing, is kept as it is. Every change reads the file again just before writing it and replaces the whole file in one step, so an edit made while Evidry was working is kept. New lines use the file's own line endings.
- Feature names, which become file names, use lowercase letters, digits and dashes only.

Settled while building the first half of `qa` ([T22](https://github.com/ahmedbinaasim/evidry/issues/44)):

- `evidry qa <file>...` reads each requirement file in one call, together with the rules already written (their IDs, states and wordings, never code), then makes one more call, only if rules were added, to ask which rules contradict each other. `--dry-run` and `--yes-send` work as in section 3. It exits `1` when a conflict was found and `0` otherwise.
- The model suggests a feature name and an ID prefix. A document whose rules are already in a file goes to that file, with that file's prefix; an unusable suggestion is replaced by one made from the document's name. IDs are numbered across all rules, cases and the highest number state has seen, so none is used twice.
- Evidry checks what the model returns. A rule or question must quote the document, and the quote must be found in it (ignoring spacing and capitals); if not it is left out and the reason is shown. `Source` names the heading above the quote, or the line. Wording that would break the file, such as a line that looks like a heading, is left out. A statement already written down, whatever the model says, is not written again, so running `qa` twice on one document changes nothing.
- A document that says something different from an existing rule never changes it: a `Proposed change` block is added (not when the rule is retired, or already has one waiting). Conflicts are written as a `Conflicts` line on both rules, added to any already there. Retired rules are not compared.
- The recorded replies used by the tests were made by a stand-in that answers from `samples/expected`, so they show how Evidry handles good answers, not how a model answers. Real models are tried in [T31](https://github.com/ahmedbinaasim/evidry/issues/53); `EVIDRY_RECORD_QA=1 npx vitest run test/qa` makes the recordings again after the instructions change.
- A marker sits on the line above the test it belongs to, and may list several rules: `// evidry: CHK-1, CHK-2`.

## 7. `unit`

1. **Baseline.** Run the existing tests. Failing and flaky ones are left out of every comparison and listed. A project with no tests starts from nothing.
2. **Choose.** The model proposes which rules apply to each function; tests already carrying a rule ID are used first. Code matched to approved rules goes first, then the least covered. Show an estimated cost before starting.
3. **Generate.** Use approved QA cases as scenarios, adding others as needed. Proposed rules may guide generation; those tests are labelled as depending on unapproved rules.
4. **Repair** only what stops a test running: imports, setup, mocks, test data setup. Never change an expected value once the test has run.
5. **Repeat.** A test must pass 5 times (configurable), alone and with the existing tests. Mixed results mean flaky: dropped.
6. **Judge.** Keep a passing test only if it catches a planted bug that the baseline tests and already kept tests all miss, **or** confirms an approved rule nothing else has confirmed. Added coverage alone is not enough ([ADR 0003](adr/0003-coverage-alone-does-not-keep-a-test.md)). Coverage is still reported.
7. **Confirm rules.** The model writes a change that breaks that one rule, applied to a temporary copy. The rule is confirmed only if the linked test then fails on its expected outcome. The change is recorded and shown. If no suitable break can be made or the test still passes, the rule stays linked with the reason; a test kept only for that rule is dropped.
8. **Failures.** See below.
9. **Stop at the spending limit**, keep finished results and list what was not reached.

**Catching a bug** means a failure caused by changed behaviour. Timeouts, syntax or load errors and crashed runs do not count.

**Failing tests** are a **suspected bug** only when all hold: linked to an approved rule; fails the same way every run; fails on the expected outcome, not in setup or import; and a second model check, given the rule and the test, agrees the test states the rule correctly. Otherwise a repeatable failure is an **unexplained failure**, noting why. Neither is ever called confirmed by Evidry.

Both are written to `evidry/held/` with a `.held` ending and the reason at the top. The user accepts one by moving it into the test folder and removing the ending, or rejects it by deleting it. A rejected scenario (rule, function, inputs) is not written again.

**A kept test that fails later** is shown by `report` as "failing, not yet judged" and left where it is. The next `unit` or `diff` run applies the conditions above.

Settled while building steps 1 to 8 ([T24](https://github.com/ahmedbinaasim/evidry/issues/46)):

- **Baseline** runs the existing tests `repeat_runs` times. One that never passes is listed as failing and one that passes only sometimes as flaky; neither counts as catching a bug or as a test that already exists.
- **Choosing**: a function takes the rules of existing tests that carry rule IDs and mention it; the rest go to the model in batches of 15 with every rule that is not retired or in conflict. Approved-rule code goes first, then the least covered by the baseline run. The estimated cost of writing the tests is shown before the first one is written.
- **Generating**: one call for each function, at most eight tests, written to a new file for each source file. Tests carry a marker, and a line saying which unapproved rules they depend on.
- **Repairing**: only a test whose setup failed, or whose file did not load, is repaired, twice at most. A repair is refused if any line that asserts changed, or the name did.
- **Repeating**: a test runs alone and with the existing tests `repeat_runs` times in all. A test that passes only some of the time, in any run, is flaky and dropped.
- **Judging**: only tests that pass on the real code count as catching a planted bug. A test is kept for the first mutant that nothing already kept catches, or as the first test of an approved rule that has no confirmation and no other kept test. Everything else is dropped with its reason, and coverage before and after is reported.
- **Confirming** (step 7): for each approved rule with a kept test and no current confirmation, the model proposes one find-and-replace inside the code matched to the rule. It is applied to the temporary copy only, and must match the code once. The rule is confirmed only if a linked test then fails on an expectation: a setup error, load error or timeout does not count. The change is kept in the rule's state beside the test and date. If the model finds no break, or every linked test still passes, the rule stays linked with that reason, and a test that was kept only for that rule is dropped. One attempt is made for each rule.
- **Failures** (step 8): a test that fails on what it expects is run alone `repeat_runs` times in all and must fail with the same message each time, else it is flaky (dropped) or unexplained. If it is linked to an approved rule and fails the same way every time, the check model, given only the rule's wording and the test, is asked whether the test states the rule correctly; if it agrees the failure is a **suspected bug**, otherwise an **unexplained failure** with the check's reason. A test linked to no approved rule is always unexplained. Each is written to `evidry/held/HELD-n/<test file name>.held` with the reason at the top, in the test's own comment style, and remembered in state with a fingerprint of its scenario (rules, function, asserting lines). A held scenario, accepted, pending or rejected, is not written again; deleting its file rejects it. A kept test that fails at the start of a later run is judged by the same conditions and left where it is. `unit` exits 1 when it holds a test or finds a kept test failing.

Settled while building `diff` ([T28](https://github.com/ahmedbinaasim/evidry/issues/50)):

- **What changed** is read from git: from the point where the current branch left `<branch>` to the files as they are now, with new files that git does not ignore. A function is changed if a line inside it was added, rewritten or removed; every function of a new file is. Only changed functions are matched to rules and have tests written. The existing tests still run as the baseline, and kept tests that fail are judged as in `unit`.
- A folder that is not a git repository, or a branch that cannot be found, exits 2. A branch with no changed source files exits 0 and calls no model.
- **Re-confirming** (in `unit` and `diff`): when a function behind a confirmed approved rule has changed and the run is working on it, the rule is broken again as in step 7, with the test that confirmed it. If it cannot be confirmed again, the run says why and the rule keeps its "code changed since" flag.

Settled while building Jest, Python and mixed repositories ([T29](https://github.com/ahmedbinaasim/evidry/issues/51)):

- **Mixed repositories**: each project in the settings is run on its own, with its own runner and baseline, and all share the rules.
- **Tests that already fail or are flaky** are skipped in the temporary copy while bugs are planted in TypeScript and JavaScript, since StrykerJS stops at any failure. A test is found by the title it is declared with; a file that still does not pass is left out of that planting. A flaky test that fails only in StrykerJS's first run is skipped as well and planting is tried again, three times at most.
- **Setup** that tests share is merged one whole statement at a time, and a repair may not change an expected exception.

**Planted bugs:** StrykerJS for TypeScript and JavaScript. For Python, Evidry's own ([ADR 0002](adr/0002-evidry-plants-python-bugs-itself.md)): change a comparison, swap an arithmetic or `and`/`or` operator, negate a condition, change a constant, replace a return value, remove a statement; configurable cap per function.

## 8. `report`

Re-runs linked tests, makes no model calls, prints a summary and writes `evidry/report.md`: rule states and flags with their evidence, the change used to confirm each rule, suspected bugs and unexplained failures, tests failing and not yet judged, conflicts, stale items, retired rules still referenced, flaky or already failing tests, and what was dropped and why. Tests that record current behaviour are marked.

Settled while building `report` ([T27](https://github.com/ahmedbinaasim/evidry/issues/49)):

- It runs the whole of each project's test suite `repeat_runs` times, so that failing and flaky tests are seen, and links tests to rules by their `evidry:` markers and by what the state remembered. It calls no model and asks for no consent.
- **States**, in this order of precedence: Contradicted (a suspected bug is held against an approved rule that is not in conflict); Confirmed (a confirmation for the rule's current wording whose test passes now, or a check by a person); Linked (a test or a case that is not retired names it); Untested. Not approved and Retired follow the rule's own status. **Flags:** stale (marks exist, none for the current wording), code changed since (only on a confirmed rule), in conflict, manual cases only (approved, cases but no test).
- A kept test that fails every time and is not held is "failing, not yet judged". **Exit code 1** when there is a suspected bug or unexplained failure held, a failing test not yet judged, or a conflict; otherwise 0.
- `qa` and `unit` save what they dropped and why in `evidry/local/results.json` (version 1), and `report` reads it for "left out of the last runs", and adds its own part. A results file that cannot be read is replaced; one of a newer version stops Evidry.

## 9. State and change detection

Committed state, one file per feature, holds only what cannot be worked out again from the files: what each approved rule, test and case looked like when last checked; rule confirmations including the breaking change; "checked" marks; rejected held tests; the highest ID used. Tests with no rule are recorded in `state/_unlinked.json` **[C6]**.

- Changes are detected by a fingerprint of the text, ignoring spacing and line endings. A typo fix counts.
- When code behind a confirmed rule changes, including a person-checked one, it stays confirmed and is flagged "code changed since" until the next `unit` or `diff` re-confirms it.
- Duplicate IDs or merge conflict markers stop Evidry and ask the user. It never renumbers or resolves by itself.

`evidry/local/` holds each person's consent to send data, the request logs of the last 20 runs (configurable) and the latest results. Results are saved as a versioned, machine-readable file. State files carry a format version too **[C7]**.

Settled while building the state files ([T11](https://github.com/ahmedbinaasim/evidry/issues/33)):

- A fingerprint ignores spacing, line endings and a leading byte order mark; any changed letter counts.
- Each approved rule remembers its **confirmations** (the test, the change that was planted, the date) and its **checks** by people, each with the rule's wording and the functions it relied on, as fingerprints. If the wording changes, those marks stop counting and the rule is **stale**; if only a function changed, the rule stays confirmed and is flagged "code changed since" until a later run records the new code. A `Checked:` line a person wrote by hand counts at once and is recorded on the next run.
- A case remembers how the rules it names were worded; it is stale when one is reworded or gone.
- A state file that has merge conflict markers, is not valid JSON, writes a key twice, has an unknown or malformed entry, or is of a newer format stops Evidry with the reason; it is never repaired or replaced. The same goes for a rule, case or test remembered in two features. Files are written with keys in order and one value to a line, so two branches that remembered different things merge without a conflict.

## 10. Settings

`evidry.yaml` holds every setting and no secrets. An unrecognised setting stops the run. Key names and defaults are **[C8]**:

| Setting | Default |
|---|---|
| `projects`: path, language, test runner | detected by `init` |
| `model` | written by `init`; no hidden default |
| `check_model` | same as `model` |
| `spend_limit_usd` (or `token_limit` with no known price) | 2 |
| `prices` | shipped table |
| `exclude` | common secret files |
| `isolation`: `container` or `none` | `container` |
| `network` | off |
| `env` (variables tests may see) | none beyond basics |
| `image` | built by Evidry |
| `test_timeout_seconds` | 60 |
| `memory_limit_mb` | 2048 |
| `repeat_runs` | 5 |
| `planted_bugs_per_function` | 20 |
| `keep_logs` | 20 |

Shapes, settled while building the loader ([T09](https://github.com/ahmedbinaasim/evidry/issues/31)):

```yaml
projects:                      # at least one
  - path: .                    # inside the repository
    language: typescript       # typescript, javascript or python
    test_runner: vitest        # vitest or jest; pytest for python
model:
  provider: anthropic          # anthropic, openai, google or openai-compatible
  name: claude-haiku-5-5
  # base_url: http://127.0.0.1:11434/v1   # needed for openai-compatible
prices:
  my-model: { input_usd_per_million: 1, output_usd_per_million: 5 }
network: off                   # off or on
env: [DATABASE_URL]            # variable names only
```

`exclude` adds to the built-in list of secret files and cannot remove from it. `prices` adds to or overrides the shipped table.

## 11. Safe running

Applies to every test Evidry runs, including existing tests and those run by `report`.

- Tests, planted bugs and rule breaks run only in a temporary copy of the repository. Only finished test files and Evidry's own files are written back.
- Docker container by default ([ADR 0004](adr/0004-container-by-default-not-required.md)). Without it Evidry stops until `isolation: none` is set; it never falls back on its own. Under `none` each run says the protection is limited.
- No network by default. A container enforces this; without one it cannot be promised.
- Tests see a few basic environment variables plus those named, never the model key. `.env` and excluded files are not copied.
- Dependencies are installed from lock files into Evidry's image (network allowed then), or the user supplies an image. A project without a lock file gets a clear message **[C9]**. Without a container, what is installed is reused.
- Every test run has a time limit that kills everything it started, and a memory limit in a container.
- No databases or other services are started. The user may allow network access to their own test service.

## 12. Models, spending and data

- Anthropic, OpenAI, Google Gemini and any OpenAI-compatible endpoint, through a library behind Evidry's own interface (Vercel AI SDK is the candidate).
- Keys come only from environment variables and are never written to files or logs.
- Calls are used for: rules, open questions and conflicts; QA cases and their second check and duplicates; rule matching; test generation and repair; rule breaks; the second check on failures.
- Spending limit per run: each call is estimated first and not made if it would exceed the limit. The figure is an estimate, not the provider's bill.
- Only what the task needs is sent: target code and closely related files, its tests, relevant requirements, rules and cases, and test output. Excluded, Git-ignored and common secret files are never sent. Detected secrets are replaced with placeholders; detection is pattern-based and incomplete.
- Every run logs the exact requests locally.
- Before first sending anything from a repository, Evidry names the provider and asks. With nobody to ask it stops, unless already confirmed or given `--yes-send` **[C10]**.
- No telemetry. Prices are not downloaded.

Settled while building model access ([T13](https://github.com/ahmedbinaasim/evidry/issues/35)):

- **Keys** are read from `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` and `GEMINI_API_KEY`, or from the variable that `api_key_env` in the `model` setting names (needed for an OpenAI-compatible server that wants a key). A variable that holds a model key cannot be listed in `env`, so tests never see it. The address of a request is always the one in the settings or the provider's own; an environment variable such as `ANTHROPIC_BASE_URL` cannot redirect it.
- **The limit** counts a call as its estimated input (three bytes to a token, plus the schema, which adds a few hundred tokens) plus everything it may write, at the model's price, before it is made. Failed tries cost nothing, a reply that could not be read is counted from the use the provider reported, and use that was not reported is counted at the estimate. A call is tried up to three times if the provider is busy or the network fails.
- **Prices** ship in a table of the models the providers list by their API names, taken from their pricing pages on the date written in the table, at the highest price where it depends on the length of the prompt. A model that is in neither the table nor the `prices` setting stops the run with a message, unless `token_limit` is set. A dry run says when the table is more than 180 days old.
- **Files that may be sent** exclude those the `exclude` setting names (which always includes the usual secret files), those Git ignores, anything outside the repository however it is reached, files over 256 KB and files that are not text. Without Git in a folder that is a Git repository, Evidry stops, since it cannot tell what is ignored.
- **Secrets** are found by their usual shapes (provider keys, tokens, private keys, passwords in URLs, quoted values of password-like names, `.env` lines) and by the exact value of any variable on this machine whose name ends in KEY, TOKEN, SECRET or PASSWORD.
- **Consent** is kept per repository, provider and address in `evidry/local/consent.json`. `--yes-send` allows one run and is not kept.
- **Logs** are `evidry/local/requests/<run>.jsonl`: each line holds what was sent after secrets were replaced, and the reply. `keep_logs: 0` keeps none.

Settled while building record and replay ([T14](https://github.com/ahmedbinaasim/evidry/issues/36)), for the repeatable checks of section 15:

- `EVIDRY_RECORD=<file>` makes real calls and keeps each reply in the file, which starts afresh; `EVIDRY_REPLAY=<file>` plays them back. Replay makes no request of any kind, needs no key and asks for no permission, since nothing is sent, but it still counts the cost and keeps to the spending limit.
- A reply is found by a key made from the provider, the model, the instructions, the prompt, the shape asked for and the most it may write, with line endings made alike so that a recording made on one system works on another. The same request made twice has two replies, played in order.
- A request that was not recorded fails and says so; it never falls back on a real call, which is how a change in what Evidry asks shows. A recording holds the request after secrets were replaced, so it holds none, and is meant to be committed with the tests that use it.

## 13. Structure

Written in TypeScript. The core is a library; the command line is a layer over it, so later surfaces can use the same core. Nothing assumes every runnable test is a unit test.

- **Core** owns rules, keep-or-drop, suspected bugs, model calls, spending, state, reports and safe running.
- **Language plugins** (TypeScript/JavaScript; Python) detect projects, find testable and changed functions, gather context, write test files, install dependencies and answer "which planted bugs does this test catch?" in one format based on the StrykerJS report.
- **Test runner plugins** (Vitest, Jest, pytest) run tests, classify outcomes (pass, failed assertion, setup or load error, timeout) and read coverage.

Plugins report facts; the core decides. All are built in and the boundary is internal. Every plugin passes one shared set of checks against a sample project, and a written guide explains how to add one.

Settled while defining the boundary ([T15](https://github.com/ahmedbinaasim/evidry/issues/37)):

- Dependencies are installed by the safe runner (section 11), which is given the projects; language plugins do not install them.
- A language plugin reports every function with its first and last line. The core works out which of them a branch changed.
- A plugin works only in the temporary copy and starts code only through the safe runner.
- The Python plugin reads source with the interpreter's own parser, so a Python 3.11 or newer must exist on the machine that runs Evidry, also when tests run in a container ([T16](https://github.com/ahmedbinaasim/evidry/issues/38)). `EVIDRY_PYTHON` names the interpreter to use instead of looking for one. Planting bugs runs in the safe runner like any test.
- StrykerJS is given the test files to run, and each must pass in full: it stops when a test fails before any bug is planted. The core therefore names files, not single tests, when it plants bugs.
- A single test that runs over the test runner's own time limit has the outcome "timeout", which is not a caught bug (found in [T19](https://github.com/ahmedbinaasim/evidry/issues/41)). pytest has no such limit unless the project uses pytest-timeout, so a test that never ends can only be stopped by the time limit of the whole run ([T17](https://github.com/ahmedbinaasim/evidry/issues/39)).
- Jest ([T20](https://github.com/ahmedbinaasim/evidry/issues/42)) is started through a small runner wrapper and reporter that Evidry copies into the temporary copy, so the project's own configuration, setup files and test environment are kept. Jest's results do not say whether an error came from setting up, tearing down or the test itself, so the wrapper listens to jest-circus and notes it; Jest 29 and 30 both work. An error thrown outside any test, or in `afterAll`, makes the tests of that file "error" rather than passed.

## 14. Distribution and website

- npm package `evidry`; Python users install Node. `npm install -g evidry`, with `npx` as an alternative.
- Evidry brings StrykerJS and the coverage tools, installed into its image or its own cache, without changing the project's manifests. Versions are pinned, except that the Vitest coverage package matches the project's Vitest version ([found in T03](https://github.com/ahmedbinaasim/evidry/issues/25)).
- Bundled dependencies are MIT, Apache-2.0, BSD or ISC, checked automatically. Anything else needs an explicit decision; no GPL or AGPL code.
- 0.x until file formats settle; published automatically from GitHub. No empty placeholder packages; an early pre-release marked not ready is published once something works.
- Website, part of the first release and live with it: `website/` in this repository, plain Astro with our own design, GitHub Pages at `ahmedbinaasim.github.io/evidry`. A front page and documentation (getting started, commands, settings, rules and cases, safety and data, languages, limits, contributing, roadmap), copyable install commands, no analytics or cookies, latest version only. Beautifully built and minimal; the design is chosen from mocks during the build. Search may be left out of a first version.

## 15. Ready for release

All of the following.

1. **Samples:** three small projects (TypeScript/Vitest, JavaScript/Jest, Python/pytest) with written requirements and expected results, covering obeyed and broken rules, a vague statement, conflicting rules, and weak, flaky and already failing tests. The same projects serve the shared plugin checks, and together they cover the mixed-repository case.
2. **Repeatable checks** with recorded model replies, all passing: keep-or-drop, suspected bugs, QA filtering, changed rules, changed code, team merges, spending limits, secret redaction. Run automatically on all three systems without a container and on Linux with one; containers on Windows and macOS checked by hand.
3. **Live runs**, three, with one named model: no suspected bug against an obeyed rule; every broken rule reported in at least two runs; the vague statement raised every time; each run within US$2. Other provider kinds only need to complete a run. The numbers are unmeasured guesses; changing them is a visible decision.
4. **Evidry on itself:** its requirements are written as rules, the flow runs on this repository, every approved rule is confirmed or says why not, and every suspected bug and held test has been judged.
5. The website is live and the install command works.

Settled while building the repeatable checks ([T30](https://github.com/ahmedbinaasim/evidry/issues/52)):

- Each of the eight checks in item 2 is named in `test/release/checklist.test.ts` with the tests that stand for it, and that file fails if one is removed or renamed.
- The flows that call a model run from recorded replies: `qa` for each sample (`test/qa/recordings`), and `unit` followed by `diff` on the three samples as one repository, with real test runners and real bug planting (`test/unit/recordings/samples.json`). The replies come from a script, so they show how Evidry reads and checks answers, not what a real model says. After a change in what Evidry asks, record again with `EVIDRY_RECORD_UNIT=1 EVIDRY_SAMPLE_TESTS=1 npx vitest run test/unit/samples.test.ts`.
- The same `unit` and `diff` flow runs without a container on all three systems (`npm run check:samples`) and in a container on Linux (`EVIDRY_DOCKER_TESTS=1 npx vitest run container.test`). On Windows and macOS the second command is run by hand with Docker Desktop.

Settled while writing the plugin guide ([T38](https://github.com/ahmedbinaasim/evidry/issues/60)):

- The guide is `docs/plugins.md`, linked from the README. It explains the two kinds of plugin, what the core relies on in each answer, how to wire one in, and the shared checks with the stub plugins as a worked example.
- Adding a test runner for an existing language touches the settings lists and the registry. Adding a language also touches the container image recipe and the test-writing prompt; the guide lists each place, since the boundary is internal and these are the only places the core knows a language by name.

## 16. Not in this release

`api` mode, GitHub Action, MCP server, editor extension, HTML review page, public benchmark, other QA formats, other languages and runners, React components, other container tools, separately published plugins, starting services, hosted service or accounts, browser end-to-end, load and security testing, automatic bug fixing.

## 17. Unverified assumptions

Check these early; each has a task.

- StrykerJS and coverage tools can be attached to a project without changing its manifests.
- StrykerJS's Vitest runner is reliable enough. Its tracker has open reports: killed bugs scored as survived, wrong "no coverage" on Windows, not exiting on Windows, and a crash with Vitest 5 debug logging.
- Python coverage per test works. The research suggests forcing coverage.py's `ctrace` core on Python 3.14 and later.
- Evidry's own Python bug planting is accurate and fast enough.
- The model library supports all four provider kinds and reports token use well enough to enforce limits.
- A usable image can be built from real lock files, including mixed repositories.
- Automated Windows and macOS machines often cannot run Linux containers.
- npm's rule on placeholder packages (not confirmed).

## Choices made while writing

None of these was discussed in a ticket. All were accepted with this spec.

| | Choice |
|---|---|
| C1 | `diff <branch>` compares with the point where the current branch left `<branch>`, including uncommitted changes |
| C2 | Exit codes 0, 1 and 2 as in section 3 |
| C3 | Evidry ignores its local files with `evidry/.gitignore`, leaving the repository's own `.gitignore` alone |
| C4 | An approved rule with nothing linked is shown as "untested" |
| C5 | Case IDs are `CASE-n`, unique across the repository |
| C6 | Tests with no rule are recorded in `state/_unlinked.json` |
| C7 | State and result files carry a format version |
| C8 | Setting names and defaults as in section 10; only the spending limit, repeat runs and logs kept were agreed |
| C9 | No lock file: stop with a message rather than guess dependency versions |
| C10 | The consent flag is `--yes-send` |
