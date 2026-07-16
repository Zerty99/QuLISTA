# QuLISTA Architecture

## Runtime

QuLISTA is a portable Node.js application with a browser client and an Express server.

```text
Browser UI
  index.html + app.js + style.css
       |
       +-- same-origin /api/* --> Express --> runtime-only PTL/PK current
       |                                      + operational JSON
       |                                      + SQLite lifecycle/blocked/RFID data
       |
       +-- same-origin /proxy --> HTTPS allowlist --> SISU API

SISU window + Work Capture extension -- one-time challenge --> Bearer in current browser tab

Runner API -- one complete pagination pass --> parking-data.js --> process-memory current
                                                       |
                                                       +--> automatic candidate projection
                                                            |
                                                            +--> manual queue action

Work Capture JSON --> diagnostic evidence for development only (no operational import)
```

The source of truth is the root project directory. `QuLISTA-portable/`, `_build/`,
`_stable/`, `_analysis/`, and release ZIP files are generated artifacts or evidence,
not editable source.

## Access Modes

- Local mode: `npm start` or `START-LOCAL.bat`; binds to `127.0.0.1` and does not require an access key.
- Network mode: `npm run start:network` or `START.bat`; binds to `0.0.0.0` and requires `QULISTA_ACCESS_KEY` with at least 16 characters.
- `START.bat` creates the LAN access key once and stores it as Windows DPAPI ciphertext
  under the persistent private `data/` directory. The plaintext key exists only in the
  server process environment. `COPY-ACCESS-KEY.bat` decrypts it for the current Windows
  user and copies it to the clipboard only after an explicit action.
- On the server computer, an exact localhost origin can obtain a random server-lifetime
  session token automatically. Direct-loopback, exact-host, origin, and custom-header checks
  protect issuance. Remote browsers still enter the LAN key once per tab.
- The LAN key/session token and SISU Bearer token are kept in browser `sessionStorage`, not
  persistent `localStorage`.
- The auth extension runs only on `https://sisu.inditex.com/*`. After an explicit local
  **Connect SISU** action it observes Authorization on exact `https://sisuapi.inditex.com`
  requests through its existing debugger permission and keeps the latest Bearer only in service
  worker memory. Exact-origin, source-window, session/document nonce, and one-time challenge
  checks protect the handoff; Web Storage scanning remains a fallback.
- Only the UI shell is public. Project files, runtime data, logs, backups, and browser profiles are outside the HTTP surface.

## Main Components

| Path | Responsibility |
| --- | --- |
| `server.js` | Static allowlist, LAN access boundary, REST API, SISU proxy, persistence, diagnostics |
| `history-store.js` | SQLite history, blocked quadrants, RFID↔POZ mappings, and idempotent migrations |
| `parking-data.js` | Complete Runner pagination and live snapshot normalization |
| `quadrant-lifecycle.js` | Meaningful PK/PTL transition events with explicit time precision |
| `assignment-fsk.js` | Safe extraction, deduplication, and normalization of FSK parking captures |
| `blocked-status.js` | Shared blocked-entry normalization and container-arrival reconciliation rules |
| `app.js` | UI state, SISU parsing, dashboard refresh, runner and assignment workflows, history |
| `index.html` | Application structure, tabs, forms, and dialogs |
| `style.css` | Responsive presentation and component states |
| `data/` | Operational JSON, `qulista.db`, migration backups, and logs; never commit or serve statically |
| `tests/server-security.test.js` | Isolated server integration and security tests |
| `tests/ui-smoke.spec.js` | Browser workflows at desktop, tablet, and phone viewports |
| `tools/sisu-capture-extension/` | Explicit-session capture of sanitized SISU, FSK, and PL Waystation traffic |

`build-portable.bat` installs dependencies with `npm ci --omit=dev`, so Playwright and
other test-only packages are not shipped in the portable runtime.

## Quadrant Assignment Workflow

1. The server reads every Runner/PK page once, follows pagination until `hasNext=false`, and
   promotes only a complete run. A partial or failed run never replaces the current PK state.
2. PTL and PK current state exists only in server process memory. Every server start has a new
   `runtimeId` and empty current state until the first complete live run. A complete later run
   replaces current state; partial or failed runs never become current.
3. Live candidates are displayed in three groups: all picked and all containers parked; all
   picked while containers are still arriving; and still picking. MSD is the primary sort key;
   the last group uses picked percentage as its secondary key.
4. The dispatcher alone adds any visible candidate to the persistent explicit queue. Queueing
   does not re-check readiness, snapshot age, container state, or PTL state. Up/down buttons are
   the primary ordering control, so drag-and-drop is not required.
5. A successful Runner refresh updates operational fields on queued and issued cards but never
   changes their membership or order. A candidate disappearing from Runner is displayed as absent
   from the latest PK update and remains in the queue.
6. The dispatcher enters four POZ digits. The server prepends `POZ`, issues only the first queued
   quadrant, and returns its QU plus the PK where it stands. It does not choose, reserve, recommend,
   or validate a PTL; the sorter may use any currently free PTL.
7. A queued or issued card leaves the operational lists only after a fresh successful dashboard
   check finds that exact QU on a checked PTL. This also handles a sorter taking a queued quadrant
   without a dispatcher issue. Completed records remain in history. Production UI and API do not
   expose a bulk assignment reset that could bypass this rule.
8. A dashboard handoff is the exception because its QU is already on a PTL when queued. It is not
   auto-completed while merely waiting; after issue, new activity on that original PTL confirms
   that sorting resumed. Returning an issued card appends it to the end of the queue.

## Blocked Quadrant Readiness

- A blocked entry keeps the assigned PTL and can optionally store a different physical PTL.
- New entries record missing item quantity and one reason: missing items, unparked container,
  or disappeared container.
- Only `container_not_parked` entries are automatically reconciled. The rule requires an exact
  QU match and uses only successful evidence observed within the freshness window. Old Runner
  records and stale/error PTL rows are ignored.
- A positive `allContainersInSorting` signal, or complete parked-container counts with no transit
  or way containers, changes the entry to `readyForResort` and gives the row a green highlight.
- Missing-item and disappeared-container blocks never become `readyForResort` automatically.
- Every blocked entry is also checked for lifecycle completion. A fresh successful check of its
  assigned or physical PTL closes the entry when its exact QU is absent, unless that QU is visible
  on another PTL checked in the same refresh. Errors and stale dashboard records are never closure
  evidence. Automatic closure removes the active entry and appends an `auto_closed` history record.

## Data Safety

Operational JSON writes use a temporary file followed by rename. A failed write
propagates to the API as HTTP 500 and leaves the previous JSON file in place.
`runner_tasks.json` keeps active NPK tasks plus a bounded set of compact completion
receipts for retry safety; full completed tasks are stored only in SQLite history and
are never returned to the operational list.
SQLite `data/qulista.db` uses WAL journaling. It stores active `blocked_quadrants`, meaningful
`quadrant_events`, confirmed `sorter_mappings`, legacy history streams, and migration markers.
The browser does not fetch history during normal startup. Opening **History** requests bounded
SQLite pages, and legacy browser history migrates only in the background after the UI is ready.
History inserts reject credential-shaped fields and values before they reach SQLite.
Routine PTL/PK polls are not persisted as operational current. The old `parking_*` tables remain
only for compatibility and are never a production source of current candidates.

`blocked.json` and existing `history_*.json` data are backed up and migrated once. A migration
marker prevents deleted blocked entries from being resurrected on a later restart. JSON export
includes lifecycle events and RFID↔POZ mappings; a deployment backup must still copy the complete
`data/` directory after a graceful stop so SQLite WAL state is preserved.

The badge barcode is handled by the official SISU login flow and can resolve the sorter login.
QuLISTA does not decrypt or persist that encrypted barcode. It stores only a separately scanned
numeric RFID value and its confirmed normalized `POZ####` mapping.

Lifecycle time precision is explicit: `source` is an upstream timestamp, `manual` is a dispatcher
action, `observed` is when QuLISTA saw a state, `inferred` is an upstream update associated with a
transition, and `interval` means the transition happened between two observations. Baseline events
mean "first observed after this server launch", not the true start time. Runner does not supply
timestamps for already parked containers, so exact first/last parking times must not be invented.

## Verification

```text
npm run check     JavaScript syntax
npm test          isolated server integration tests
npm run test:ui   Playwright browser tests
npm run verify    complete local merge gate
npm audit         dependency vulnerability check
```

## Next Structural Step

Do not split files merely by line count. Extract in this order when behavior is covered:

1. SISU client and response normalization from `app.js`.
2. Dashboard refresh orchestration and transition detection.
3. Assignment rules shared by server and browser.
4. Move additional operational JSON behind repository boundaries only when its
   transaction or query needs justify a SQLite table; do not migrate small state merely
   for uniformity.
