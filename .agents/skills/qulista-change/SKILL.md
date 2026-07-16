---
name: qulista-change
description: Implement focused QuLISTA features, bug fixes, or refactors across server.js, app.js, domain helpers, HTML/CSS, and tests. Use when application behavior changes; do not use for documentation-only work, generic advice, or release packaging alone.
---

# QuLISTA Change

## Establish the contract

1. Map the request to the smallest affected execution path: route, validation,
   normalization, persistence, browser state, DOM rendering, or storage sync.
2. Use `rg` to find the path and its existing tests. Read targeted regions of
   large files instead of loading or reformatting them wholesale.
3. State the behavioral invariant and failure case before editing when the
   change touches blocked status, assignment, authentication, proxying, imports,
   or persistence.

## Implement narrowly

- Preserve the plain-JavaScript CommonJS/IIFE architecture and existing API,
  JSON, DOM-ID, local/session-storage, and portable-asset contracts.
- Keep live `data/`, captures, logs, credentials, and release copies out of the
  change and its fixtures.
- Preserve local versus network mode, redaction, proxy/static allowlists, atomic
  writes, and legacy-data normalization.
- Add or update the smallest regression test that proves the requested behavior.
- Avoid unrelated cleanup, dependency additions, bulk formatting, and automatic
  migration of the large root files.

## Verify by surface

| Changed surface | Minimum checks |
| --- | --- |
| Any JavaScript | `npm run check` |
| Blocked/readiness logic | `node --test tests/blocked-status.test.js` |
| Server, API, persistence, assignment | `node --test tests/server-security.test.js` |
| Capture sanitization | `node --test tests/sisu-capture.test.js` |
| Browser behavior or layout | Use `$qulista-ui-qa` |
| Cross-layer or release-critical behavior | `npm run verify` |

Finish with `git diff --check` and inspect the diff for accidental edits outside
the bounded path. Report which checks ran and any check that could not run.
