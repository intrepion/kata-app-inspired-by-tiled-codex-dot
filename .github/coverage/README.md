# Tilehaven authored coverage

Run from the repository root:

```sh
npm ci --prefix .github/coverage --ignore-scripts --no-audit --no-fund
node .github/coverage/node_modules/playwright/cli.js install --only-shell chromium
npm --prefix .github/coverage run report
```

The report covers 235/235 authored lines and 545/557 branches (97.84%). It combines the Node model/archive suites, actual Chromium map editor tests, and a real HTTP preview. Scope is unchanged. The preview test observes default listen settings while binding to an ephemeral loopback port.

Twelve unhit alternatives remain in the denominator: two unused empty-selection display fallbacks; three defensive pointer-capture/leave paths; three layer-limit and layer-order guards behind disabled controls; one unused dialog-label default; the redundant redo history cap; the impossible atlas index outside its 1–24 loop; and the server's outside-root guard. An optional raw map can be written by passing a filename to `node .github/coverage/report.cjs`.
