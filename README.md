# Evidry

## Developing

Needs Node 22.12 or newer.

```sh
npm ci
npm run check
```

`check` runs lint, type checking, tests, the build and the licence check. After a build, `node dist/bin.js` runs the command.

## Adding a language or test runner

See [the plugin guide](docs/plugins.md).
