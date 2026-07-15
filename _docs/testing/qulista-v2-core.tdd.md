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

## Coverage

Command:

```text
node --experimental-test-coverage --test tests/v2-*.test.js
```

Result for v2 production modules after the migration slice: 99.07% lines,
82.90% branches, and 97.39% functions.  All 21 Node tests passed.

## Known gaps

This evidence covers the first runnable v2 vertical slice.  Full product parity
still requires the typed SISU refresh adapters, missing-SKU/scanner workflow,
portable packaging, and final cross-version migration and
rollback verification.  The existing v1 `npm test` baseline also has one
independent timeout failure in `tests/network-check.test.js`; no v2 test uses
that live diagnostic path.
