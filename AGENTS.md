# QuLISTA Repository Guide

## Project

QuLISTA is a private, portable Node.js application for PTL sorting workflows. It
uses an Express server, a browser client without a bundler, JSON persistence, and
a Chrome/Edge work-capture extension.

Read `_docs/ARCHITECTURE.md` before changing a workflow or system boundary. Use
the current code and tests as the source of truth when older task or plan
documents disagree.

## Architecture

- `server.js` — Express entry point, static-file allowlist, LAN authentication,
  REST API, SISU proxy, JSON persistence, logs, and diagnostics.
- `app.js` — browser state, rendering, SISU parsing, dashboard refresh, runner,
  assignment, and history workflows.
- `blocked-status.js` — shared browser/CommonJS rules for blocked-quadrant
  normalization, readiness, and automatic closure.
- `assignment-fsk.js` — server-side parsing and normalization of sanitized FSK
  imports.
- `index.html` and `style.css` — application structure and responsive layout.
- `tools/sisu-capture-extension/` — sanitized SISU/FSK/PL Waystation capture.
- `tests/*.test.js` — Node unit and isolated server integration tests.
- `tests/*.spec.js` — Playwright browser and viewport workflows.

The root source files are authoritative. `QuLISTA-portable/`, `_build/`,
`_stable/`, `_archive/`, release ZIPs, and similar copies are generated
artifacts.

## Security and data boundaries

- Treat `data/` and its logs as live private operational state. Do not read,
  edit, reset, copy, or use it in tests unless the user explicitly places that
  data in scope.
- Do not inspect or publish `_analysis/`, `dokiz/`, `_backup/`,
  `.codex-remote-attachments/`, browser profiles, private SISU captures,
  `.env*`, credentials, keys, `.lic`, or `.qlc` files without explicit scope.
- Never print or persist Bearer/JWT values, cookies, access keys, or copied
  authorization headers. Preserve capture redaction and import sanitization.
- Preserve the explicit static-file allowlist. Never expose the repository root
  through broad static middleware.
- Preserve network-mode authentication, the HTTPS proxy allowlist, request
  validation, and truthful 4xx/5xx responses.
- Bearer and network access tokens must remain session-scoped; do not
  reintroduce persistent storage for them.
- Runtime JSON writes must remain atomic and must not report success after a
  failed write.
- Tests and diagnostics must use temporary or ignored test data, never live
  `data/`.

## Change discipline

- Before implementing any non-trivial feature, integration, module, algorithm,
  dependency choice, refactor, or architectural change, use the
  `github-reuse-scout` skill first. Produce a reuse research report under
  `docs/reuse-research/<feature-slug>.md` before substantial implementation.
  The report must list searched candidates, license notes, selected reuse
  strategy (`dependency`, `adapt-pattern`, `limited-port`, or `build-fresh`),
  adaptation plan, risks, and verification plan. Trivial typo fixes, one-line
  local changes, and purely mechanical edits may skip the full report with a
  short explanation.
- Search with `rg` and read only the relevant regions before editing.
- Keep changes narrow in `app.js`, `server.js`, `index.html`, and `style.css`.
  Do not rewrite or auto-format whole legacy files for a localized change.
- Preserve the existing plain-JavaScript, CommonJS/IIFE, offline-first
  architecture unless a broader migration is explicitly requested.
- Do not split files merely because they are large. Extract a coherent boundary
  only when its behavior is understood and protected by relevant tests.
- `blocked-status.js` runs in Node and the browser; preserve both exports and its
  load order before `app.js`.
- When adding a browser asset, update every required surface: `index.html`, the
  `server.js` `PUBLIC_FILES` allowlist, `build-portable.bat`, and affected tests.
- Keep Ukrainian and Polish UI text consistent when changing user-facing
  behavior.
- Do not hand-edit vendored or minified `js/JsBarcode.all.min.js`.
- Add dependencies only when they materially simplify the requested work.
  QuLISTA must remain usable offline, and portable builds ship production
  dependencies only.
- Preserve unrelated user changes and inspect the final diff for accidental
  broad edits.

## Agent use

- Keep implementation ownership in the primary agent.
- Use `explorer` for bounded, read-only execution-path and contract tracing.
- Use `reviewer` for high-risk or cross-layer diffs and request concrete,
  severity-ranked findings rather than style commentary.
- Use `docs_researcher` only when behavior depends on current external
  documentation.
- Parallelize independent reads, tests, and reviews. Do not run overlapping
  write-heavy subagents against the same files.

## Verification

Choose checks in proportion to changed behavior; this project has no fixed
coverage target.

- JavaScript syntax: `npm run check`
- Blocked/readiness rules: `node --test tests/blocked-status.test.js`
- Server/API/security/persistence/assignment:
  `node --test tests/server-security.test.js`
- Capture redaction and URL classification:
  `node --test tests/sisu-capture.test.js`
- All Node tests: `npm test`
- Browser/UI behavior: `npm run test:ui`
- Full cross-layer or release gate: `npm run verify`
- Diff hygiene: `git diff --check`

For layout changes, exercise the affected Playwright flow at desktop, tablet,
and mobile viewports. For a localized non-UI change, prefer the relevant Node
test over the full browser suite.

Node integration tests use temporary fixtures. Playwright writes ignored output
under `test-results/`, requires Microsoft Edge, uses port 3100, and starts
network mode with a test key; run it only in an appropriate trusted environment.

Do not use `npm start`, `START*.bat`, or live SISU requests as routine
verification: they create runtime data or logs, may open a browser, and network
mode can expose a LAN listener. Do not run `build-portable.bat` unless a portable
or release build is requested; it deletes and recreates generated directories,
downloads Node.js, and installs dependencies.

Run `npm audit --audit-level=high` for dependency/security work or release
validation, not for every source or documentation edit. Never apply
`npm audit fix` automatically.

## Behavioral invariants

- A blocked quadrant may auto-close only after a fresh successful check proves
  its exact QU is absent from the relevant PTL and not present on another
  checked PTL.
- Errors, stale dashboard records, and failed authorization are never closure
  evidence.
- Only `container_not_parked` entries can automatically become ready for resort.
- FSK imports persist normalized operational fields only; raw captures and
  credentials must not be stored.
- Assignment issues the first explicitly queued ready quadrant and reserves
  only a free PTL.
- New browser code and assets must remain available in the offline portable
  package.
