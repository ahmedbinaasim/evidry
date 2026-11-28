## win32, Node v22.23.5

| Case | Stryker | Coverage | Replay agrees | Manifests | Stryker time |
|---|---|---|---|---|---|
| vitest4-npm-external | no report (exit 1) | byName:fail byPath:fail | - | unchanged | 3s |
| vitest4-npm-nested | NoCoverage 2, Killed 13, Survived 2 | byName:fail byPath:fail linked:ok | 17/17 | unchanged | 7s |
| vitest4-npm-nosave | NoCoverage 2, Killed 13, Survived 2 | byName:ok byPath:ok | - | unchanged | 7s |
| vitest4-pnpm-nested | NoCoverage 2, Killed 13, Survived 2 | byName:fail byPath:fail linked:ok | 17/17 | unchanged | 7s |
| vitest4-pnpm-nosave | not run | - | - | - | - |
| vitest5-npm-external | no report (exit 1) | byName:fail byPath:fail | - | unchanged | 3s |
| vitest5-npm-nested | NoCoverage 2, Killed 13, Survived 2 | byName:fail byPath:fail linked:ok | 17/17 | unchanged | 6s |
| vitest5-npm-nosave | NoCoverage 2, Killed 13, Survived 2 | byName:ok byPath:ok | - | unchanged | 8s |
| vitest5-pnpm-nested | NoCoverage 2, Killed 13, Survived 2 | byName:fail byPath:fail linked:ok | 17/17 | unchanged | 6s |
| vitest5-pnpm-nosave | not run | - | - | - | - |
| jest29-npm-external | NoCoverage 2, Killed 14, Survived 2 | builtin:ok | - | unchanged | 6s |
| jest29-npm-nested | NoCoverage 2, Killed 14, Survived 2 | builtin:ok | 18/18 | unchanged | 6s |
| jest29-npm-nosave | NoCoverage 2, Killed 14, Survived 2 | builtin:ok | - | unchanged | 6s |
| jest29-pnpm-nested | no report (exit 1) | builtin:ok | - | unchanged | 3s |
| jest29-pnpm-nosave | not run | - | - | - | - |
| jest30-npm-external | NoCoverage 2, Killed 14, Survived 2 | builtin:ok | - | unchanged | 5s |
| jest30-npm-nested | NoCoverage 2, Killed 14, Survived 2 | builtin:ok | 18/18 | unchanged | 5s |
| jest30-npm-nosave | NoCoverage 2, Killed 14, Survived 2 | builtin:ok | - | unchanged | 5s |
| jest30-pnpm-nested | no report (exit 1) | builtin:ok | - | unchanged | 3s |
| jest30-pnpm-nosave | not run | - | - | - | - |
| jest30-npm-nested-docblock | no report (exit 1) | builtin:ok | - | unchanged | 3s |
| jest29-npm-nested-docblock | no report (exit 1) | builtin:ok | - | unchanged | 4s |
| vitest4-npm-nested-coverage-mismatch | NoCoverage 2, Killed 13, Survived 2 | byName:fail byPath:fail linked:fail | 17/17 | unchanged | 7s |
