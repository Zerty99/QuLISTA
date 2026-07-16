# QuLISTA v2 Architecture

## Goal

QuLISTA v2 is a separate, clean implementation of the PTL sorting workflow.
It must be possible to run and verify v2 without changing the current QuLISTA
source files or its live `data/` directory.  The existing application remains
the operational fallback until v2 passes the complete parity gate.

## Evidence behind the design

The v1 code, tests, architecture document, and privacy-safe aggregates from the
existing logs establish these facts:

- the operator works with 130 PTL stations and needs one coherent view of PTL,
  Runner, blocked, assignment, and history state;
- three independent state polls generated more than 8,000 HTTP requests in the
  inspected sessions, although they represent one operator workspace;
- 1,684 station checks recorded the same upstream authorization failure, so v2
  must stop a refresh batch after an authentication failure instead of repeating
  it for every PTL;
- current PTL and PK observations are runtime evidence, while blocked entries,
  manual queue decisions, sorter mappings, and lifecycle events are durable;
- failed, partial, stale, or unauthorized checks are never evidence that a QU
  is ready, absent, completed, or safe to issue.

No identifiers, raw captures, credentials, or log payloads are copied into v2
fixtures or documentation.

## User journeys

1. As a dispatcher, I open one workspace and receive one versioned operational
   snapshot instead of several independently timed state reads.
2. As a dispatcher, I refresh SISU once and either receive a complete stable
   snapshot or a clear batch-level failure that leaves the previous evidence
   unchanged.
3. As a dispatcher, I see newly ready Runner candidates automatically, but only
   my explicit action can add or reorder the assignment queue.
4. As a sorter, I scan an RFID value and receive only the first manually queued
   QU, only when a confirmed POZ mapping and a freshly proven free PTL exist.
5. As a dispatcher, I block a QU with its reason and physical PTL.  Only an
   unparked-container block may automatically become ready for resort.
6. As a dispatcher, I trust automatic closure only after fresh successful PTL
   checks prove the exact QU absent everywhere checked.
7. As an auditor, I can search a single lifecycle timeline without storing
   routine unchanged PTL/PK polls or any credential-shaped value.
8. As an administrator, I can import a validated v1 operational export into an
   empty v2 database and can keep using v1 until parity verification succeeds.
9. As a dispatcher, I can open a missing-item block, read a normalized SISU
   discrepancy report, search it, copy it, export CSV, or print it without
   changing SISU or persisting the report.

## Runtime boundary

```text
v2 browser (one application shell)
        |
        +-- GET /api/v2/state --------> one revisioned operational snapshot
        +-- POST /api/v2/commands ----> validated explicit state transitions
        +-- POST /api/v2/refresh -----> one bounded upstream refresh batch
        +-- GET /api/v2/history ------> paged lifecycle events
                                           |
                                           +-- runtime PTL/PK evidence
                                           +-- SQLite durable workflow state
                                           +-- append-only lifecycle events
```

The first implementation remains portable Node.js, Express, SQLite, and a
bundler-free browser client.  This keeps offline installation and Windows
portable packaging possible while replacing the v1 monolith with explicit
modules.

## Module boundaries

| Module | Responsibility |
| --- | --- |
| `v2/domain/` | Pure normalization, readiness, blocked reconciliation, queue, and issuance rules |
| `v2/application/` | Commands, snapshot assembly, refresh orchestration, and optimistic revisions |
| `v2/infrastructure/` | SQLite repositories, atomic transactions, safe logs, and SISU adapters |
| `v2/http/` | Static allowlist, local/network authentication, validation, and truthful HTTP errors |
| `v2/public/` | Accessible, responsive, Ukrainian/Polish operator UI |
| `tests/v2-*.test.js` | Unit and isolated API/persistence regression tests |
| `tests/v2-*.spec.js` | Desktop, tablet, and mobile operator journeys |

## State model

- Runtime evidence: latest complete PTL batch, latest complete Runner batch,
  runtime id, refresh health, and source timestamps.  It is cleared on restart.
- Durable operational state: blocked quadrants, queue positions, active and
  completed assignments, confirmed RFID-to-POZ mappings, settings, and schema
  migrations.
- Durable audit state: meaningful lifecycle transitions and explicit operator
  commands.  Unchanged polling responses are metrics, not history records.
- Browser state: language, layout preference, and session-scoped access/SISU
  tokens.  Tokens never enter persistent web storage.

Every operational snapshot has `runtimeId`, monotonically increasing `revision`,
`generatedAt`, source freshness, and the complete view needed to render the
workspace.  A command includes the revision it was based on; stale conflicting
commands return HTTP 409 and the latest revision.

## Non-negotiable invariants

- Background refresh can project candidates and apply only the explicitly
  evidence-driven blocked readiness/auto-closure rules. It cannot queue,
  reorder, issue, complete, release, or create blocked work for an operator.
- Assignment chooses the first explicit queue item and reserves only a PTL that
  a fresh successful check proves free.
- A failed or stale PTL/Runner batch never replaces current evidence.
- Only `container_not_parked` can automatically become ready for resort.
- Automatic blocked closure requires fresh successful checks and exact QU
  absence across every checked PTL; errors are unknown, not absence.
- SQLite changes that affect both current state and lifecycle history commit in
  one transaction.
- API validation uses allowlists and parameterized SQL.  Browser assets use an
  explicit static allowlist and a strict CSP.
- Access keys and SISU Bearer values remain session-scoped and are redacted from
  logs, exports, errors, and tests.

## Delivery and parity gate

v2 is delivered by vertical workflow slices.  Each slice starts with a failing
test, then implements domain, persistence, API, and UI behavior.  v1 remains
untouched until all of these gates pass:

1. domain and isolated API tests for every invariant;
2. import of a sanitized v1 export into an empty temporary v2 database;
3. browser journeys for dashboard, blocked, queue/issue, Runner, and history at
   desktop, tablet, and mobile viewports;
4. static-file, authentication, validation, redaction, proxy, and failed-write
   security tests;
5. offline portable build verification and a documented rollback to v1.

All five gates passed on 2026-07-15. The isolated output is generated under
`_build/QuLISTA-v2-portable`; it contains bundled Node.js, production-only
dependencies, an empty `data-v2/`, launchers, rollback instructions, and a
SHA-256 build manifest. The existing v1 runtime and live `data/` remain separate.
