# QuLISTA Architecture

## Runtime

QuLISTA is a portable Node.js application with a browser client and an Express server.

```text
Browser UI
  index.html + app.js + style.css
       |
       +-- same-origin /api/* --> Express --> JSON files in data/
       |
       +-- same-origin /proxy --> HTTPS allowlist --> SISU API

Work Capture extension --> sanitized JSON/TXT --> /api/assignment/import
                                                --> assignment-fsk.js
                                                --> data/assignment.json
```

The source of truth is the root project directory. `QuLISTA-portable/`, `_build/`,
`_stable/`, `_analysis/`, and release ZIP files are generated artifacts or evidence,
not editable source.

## Access Modes

- Local mode: `npm start` or `START-LOCAL.bat`; binds to `127.0.0.1` and does not require an access key.
- Network mode: `npm run start:network` or `START.bat`; binds to `0.0.0.0` and requires `QULISTA_ACCESS_KEY` with at least 16 characters.
- The network key and SISU Bearer token are kept in browser `sessionStorage`, not persistent `localStorage`.
- Only the UI shell is public. Project files, runtime data, logs, backups, and browser profiles are outside the HTTP surface.

## Main Components

| Path | Responsibility |
| --- | --- |
| `server.js` | Static allowlist, LAN access boundary, REST API, SISU proxy, persistence, diagnostics |
| `assignment-fsk.js` | Safe extraction, deduplication, and normalization of FSK parking captures |
| `blocked-status.js` | Shared blocked-entry normalization and container-arrival reconciliation rules |
| `app.js` | UI state, SISU parsing, dashboard refresh, runner and assignment workflows, history |
| `index.html` | Application structure, tabs, forms, and dialogs |
| `style.css` | Responsive presentation and component states |
| `data/` | Runtime JSON data and logs; never commit or serve statically |
| `tests/server-security.test.js` | Isolated server integration and security tests |
| `tests/ui-smoke.spec.js` | Browser workflows at desktop, tablet, and phone viewports |
| `tools/sisu-capture-extension/` | Explicit-session capture of sanitized SISU, FSK, and PL Waystation traffic |

`build-portable.bat` installs dependencies with `npm ci --omit=dev`, so Playwright and
other test-only packages are not shipped in the portable runtime.

## Quadrant Assignment Workflow

1. A sanitized FSK/parking JSON or TXT capture is imported through the Assignment tab.
2. Only normalized operational fields are persisted; copied headers, Bearer values, cookies,
   and the raw capture are not written to `data/assignment.json`.
3. A quadrant is ready only when its parking phase is `CONSOLIDATED`, every container is
   parked, and no container remains in transit or in way.
4. The dispatcher moves ready quadrants into an explicit ordered queue.
5. A sorter presents a REF badge. The server issues only the first queued quadrant, reserves
   a currently free PTL, records the decision, and prepares a PTL/QU print ticket.
6. Completing closes the assignment. Releasing removes the PTL reservation and appends the
   quadrant to the end of the queue.

## Blocked Quadrant Readiness

- A blocked entry keeps the assigned PTL and can optionally store a different physical PTL.
- New entries record missing item quantity and one reason: missing items, unparked container,
  or disappeared container.
- Only `container_not_parked` entries are automatically reconciled. The rule requires an exact
  QU match and uses fresh dashboard container signals first, then normalized FSK parking data.
- A positive `allContainersInSorting` signal, or complete parked-container counts with no transit
  or way containers, changes the entry to `readyForResort` and gives the row a green highlight.
- Missing-item and disappeared-container blocks never become `readyForResort` automatically.
- Every blocked entry is also checked for lifecycle completion. A fresh successful check of its
  assigned or physical PTL closes the entry when its exact QU is absent, unless that QU is visible
  on another PTL checked in the same refresh. Errors and stale dashboard records are never closure
  evidence. Automatic closure removes the active entry and appends an `auto_closed` history record.

## Data Safety

Writes use a temporary file followed by rename. A failed write propagates to the API
as HTTP 500 and leaves the previous JSON file in place. The current JSON store is
appropriate for a small trusted installation, but high-volume history should move to
SQLite before the event count grows substantially.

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
4. JSON persistence behind a repository interface, then replace the implementation with SQLite.
