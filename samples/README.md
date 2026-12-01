# Sample projects

Three small projects with known faults, used to check Evidry (spec section 15.1).

```text
repo/                 what Evidry is run on; all three together are the mixed repository
  shop-ts/            TypeScript, Vitest
  booking-js/         JavaScript, Jest
  library-py/         Python, pytest
expected/             what should be found; kept outside repo/ so Evidry cannot read it
  <name>.yaml         rules the code obeys or breaks, open questions, conflicts, existing tests
  <name>.oracle.*     one test per rule that proves the claim
```

Each project has rules its code obeys and rules it breaks, one statement too vague to
test, one pair of conflicting statements, and existing tests that are sound, weak, flaky
and already failing. The faults are deliberate: **do not fix them**, and do not add comments
that point at them.

## Checking the samples

Each project needs its own dependencies first.

```sh
cd samples/repo/shop-ts && npm ci
cd ../booking-js && npm ci
cd ../library-py && python -m pip install -r requirements.txt
cd ../../..
npm run check:samples
```

This runs every project's tests and oracle through the safe runner, in a temporary copy.
Set `EVIDRY_PYTHON` to use a particular Python, such as one in a virtual environment.

The flaky tests pass or fail at random, about half the time each, so the check runs them
until it has seen both.
