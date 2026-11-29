# T04: planting Python bugs

**Result: works.** The six kinds of bug can be planted with Python's own `ast` module and judged with pytest, on Windows, macOS and Linux with Python 3.11 and 3.14 (and Windows with 3.12). ADR 0002 stands.

## What was run

`plant.py` rewrites only the bytes of one syntax node and keeps the line count. `run.py` plants into a copy of a small fixture and runs pytest once per bug, in a new process.

```sh
pip install pytest==9.2.0 coverage==7.17.5
python research/t04/run.py
```

Raw results are in `results/`.

## Accuracy

- **Outcomes:** 42 bugs (30 caught, 10 survived, 2 timed out) matched the outcomes written down by hand before the first run, on every system.
- **Running only covering tests** gave the same outcomes as running all tests.
- **The edit itself:** about 4,000 bugs planted into standard library files per run all parsed to the intended syntax tree and kept the line count.
- **Encodings:** CRLF with tabs, a BOM and a Latin-1 encoding comment survived planting.
- **Coverage per test** works. On 3.14 the default coverage core and `ctrace` gave the same line-to-test mapping. Which core "default" picked was not checked.

## Speed

One process per bug, running only covering tests, timeouts left out:

| | Seconds per bug, 1 worker |
|---|---|
| Linux | 0.25 to 0.38 |
| macOS | 0.14 to 0.20 |
| Windows | 0.39 to 0.49 |

- Almost all of it is starting Python and pytest: an unmutated run of the whole fixture took about the same.
- Four workers on 4-CPU runners finished roughly 2.4 to 2.6 times sooner than one.
- Planting itself took 0.2 to 2.4 ms per bug, including a compile check.
- A bug that loops forever costs the whole time limit (20 s here, 60 s by default in the spec), so a few of them can dominate a run. A limit based on the unmutated run time would be much cheaper.

## What T16 must do

1. **Delete `__pycache__` in the copy.** A same-size edit within the same second ran the old compiled file, even with `PYTHONDONTWRITEBYTECODE=1`. The experiment forces the timestamp to show it.
2. **Check that tests import the copy.** With the original installed (simulated by putting it on `sys.path`) and a `src` layout, a copy that raises on import still "survived". Putting the copy's folder first fixed it. A deliberately broken module that must fail is a cheap check.
3. **Drop bugs that do not compile.** Removing an assignment can leave a later `nonlocal` with no binding (0 to 3 per 4,000).
4. **Do not swap arithmetic operators on strings.** It only raises `TypeError`, which any test "catches". The experiment skips this when an operand is a string literal; strings held in variables are still affected.
5. **Count only failures in the test body.** Load errors, setup errors, crashes and timeouts are reported separately.

## Choices made here that the spec does not fix

- Only code inside functions is changed, not signatures, decorators, annotations, docstrings, f-strings or `match` patterns.
- "Replace a return value" means `return None`. "Remove a statement" covers expressions, assignments, `raise`, `break` and `continue`.
- Over the per-function cap, bugs are taken one kind at a time in turn.

## Not tested

- A real project: heavy imports, pytest plugins (plugin loading was switched off here), `conftest.py` fixtures, `unittest`-style tests, a real editable install, parallel runs of tests that share files or ports.
- Previous major pytest version.
- How many surviving bugs on real code are equivalent to the original, so that no test could catch them.
- Killing processes started by a test (T07).
