# QuLISTA v2 Core TDD Evidence

## Source

Journeys and invariants were derived from the current QuLISTA code, tests,
`_docs/ARCHITECTURE.md`, privacy-safe aggregate counts from live logs, and the
clean-slate contract in `_docs/V2-ARCHITECTURE.md`.

## User journeys covered

- A dispatcher receives one revisioned workspace snapshot.
- Fresh complete Runner evidence projects candidates but never queues them.
- A dispatcher explicitly adds and reorders queue entries.
- A confirmed RFID-to-POZ mapping receives only the first queued QU and only on
  a freshly proven free PTL.
- A dispatcher adds and removes normalized blocked quadrants.
- A successful stable refresh readies or auto-closes blocked work only from
  fresh exact evidence and commits the transitions in one revision.
- A dispatcher reads missing SKU discrepancies for a `missing_items` block,
  including safe partial results, search, CSV, copy, and print.
- An administrator imports only normalized operational state from a v1 schema-2
  export into an empty v2 database.
- Failed PTL checks remain unknown and cannot prove automatic closure.
- LAN mode protects all v2 API state and does not expose source files.
- The operator workflow remains usable by keyboard at desktop, tablet, and
  mobile widths.

## RED and GREEN evidence

| Stage | Command | Result | Evidence |
| --- | --- | --- | --- |
| Domain RED | `node --test tests/v2-workflows.test.js` | FAIL | `MODULE_NOT_FOUND: ../v2/domain/workflows` |
| Domain GREEN | `node --test tests/v2-workflows.test.js` | PASS | 5 initial domain contract tests passed |
| API RED | `node --test tests/v2-api.test.js` | FAIL | `MODULE_NOT_FOUND: ../v2/http/create-app` |
| API GREEN | `node --test tests/v2-api.test.js` | PASS | 4 initial isolated API tests passed |
| UI RED | `npx playwright test -c playwright.v2.config.js --project=desktop --grep "dense workspace"` | FAIL | v2 shell did not exist, so the isolated web server could not become ready |
| UI GREEN | `npm run v2:test:ui` | PASS | 7 passed across desktop/tablet/mobile; 2 intentionally viewport-independent tests skipped |

Checkpoint commits preserving the sequence are `eb1a721`, `46ae83f`,
`82584f8`, `41362f0`, `2df9297`, `2192aca`, and `1ef1e10`.

## Test specification

| # | What is guaranteed | Test target | Type | Result |
| --- | --- | --- | --- | --- |
| 1 | Snapshot contains all workspace domains under one revision and strips credential/raw fields | `tests/v2-workflows.test.js` | unit | PASS |
| 2 | Only fresh, complete, consolidated Runner evidence becomes queueable | `tests/v2-workflows.test.js` | unit | PASS |
| 3 | Issuance requires confirmed mapping, first manual queue entry, and fresh free PTL | `tests/v2-workflows.test.js`, `tests/v2-api.test.js` | unit/integration | PASS |
| 4 | Blocked readiness and closure preserve exact-QU/fresh-success invariants | `tests/v2-workflows.test.js` | unit | PASS |
| 5 | Durable commands commit state, revision, and lifecycle event in one SQLite transaction | `tests/v2-api.test.js` | integration | PASS |
| 6 | Stale revisions return HTTP 409 and validation errors use bounded machine codes | `tests/v2-api.test.js` | integration/security | PASS |
| 7 | Network API requires a timing-safe access-key match and source files are not public | `tests/v2-api.test.js` | integration/security | PASS |
| 8 | Queue, blocked, mapping, issue, complete, release, history, and rate-limit commands work through v2 API | `tests/v2-api.test.js` | integration | PASS |
| 9 | Dispatcher queue/issue and blocked journeys work in Edge | `tests/v2-ui.spec.js` | E2E | PASS |
| 10 | Layout does not overflow at 1440×900, 768×1024, or 390×844 | `tests/v2-ui.spec.js` | responsive E2E | PASS |
| 11 | v1 import rejects incompatible/credential-shaped data and commits the normalized projection atomically | `tests/v2-import.test.js` | unit/integration/security | PASS |
| 12 | Stable SISU refresh keeps the Bearer request-scoped, verifies Runner twice, and never promotes partial evidence | `tests/v2-refresh.test.js` | integration/security | PASS |
| 13 | Successful refresh reconciles blocked readiness and exact-absence closure in the same durable revision | `tests/v2-refresh.test.js` | integration | PASS |
| 14 | Missing-SKU collection uses exact SISU routes, strips URL secrets, supports safe partial results, and remains read-only | `tests/v2-missing-skus.test.js` | unit/integration/security | PASS |
| 15 | Scanner workflow, search, CSV export, ARIA tabs, and responsive layout work at desktop, tablet, and mobile sizes | `tests/v2-ui.spec.js` | E2E/accessibility | PASS |
| 16 | Portable builder emits only the v2 allowlist, bundled Node, empty data directory, launchers, and a hash manifest | `tests/v2-portable.test.js` | build/security | PASS |

## Coverage

Command:

```text
node --experimental-test-coverage --test tests/v2-*.test.js
```

Final result for v2 production modules: 97.01% lines, 76.63% branches, and
97.77% functions. All 33 Node tests passed. The final Edge matrix passed 11
tests with four intentionally viewport-independent cases skipped, and
`npm audit --omit=dev --audit-level=high` reported zero vulnerabilities.

## Intentional boundaries

- Missing-SKU is read-only: it never finalizes a quadrant or writes raw SISU
  responses to disk.
- Live SISU credentials are not fixtures. Exact routes, stable batches,
  authorization failure, partial results, redaction, and response bounds are
  verified with isolated typed adapters.
- QuLISTA v1 remains the rollback runtime; v2 never reads or overwrites its live
  `data/` directory.
- The existing v1 `npm test` baseline has one independent timeout in
  `tests/network-check.test.js`; no v2 path uses that live diagnostic.
