---
name: qulista-ui-qa
description: Verify QuLISTA browser behavior, layout, keyboard access, and responsive regressions after changes to app.js, index.html, style.css, or UI-facing APIs. Use for UI defects and visual changes; do not use for server-only changes with no browser contract impact.
---

# QuLISTA UI QA

## Select the smallest browser check

1. Read `playwright.config.js` and the relevant test in
   `tests/ui-smoke.spec.js` before running or editing tests.
2. Use the existing Playwright `webServer`; it starts port 3100 with an isolated
   `QULISTA_DATA_DIR` and a test access key. Do not start the live app or use
   production `data/`.
3. Run a focused journey first:

   ```powershell
   npx playwright test tests/ui-smoke.spec.js --grep "<journey>"
   ```

4. Run the full UI spec when the change crosses tabs, shared layout, auth,
   dashboard refresh, or assignment flows:

   ```powershell
   npx playwright test tests/ui-smoke.spec.js
   ```

The configured desktop, tablet, and mobile projects are the supported viewport
matrix. Do not replace them with invented device coverage.

## Inspect behavior

- Trace each changed control from DOM ID and event listener through state,
  storage, API synchronization, and rerendering.
- Preserve semantic locators, keyboard navigation, dialog focus, reachable
  header actions, and content that stays inside the viewport.
- Treat SISU authorization, server access keys, copied data, and logs as private.
- Escape or safely construct dynamic content; do not weaken sanitization to make
  a test pass.
- On failure, inspect the first meaningful error plus retained trace or
  screenshot. Fix product behavior unless the assertion is demonstrably stale.

## Finish

Run `npm run check`, rerun the focused journey, then run the broader UI spec when
risk warrants it. Summarize viewports exercised, artifacts inspected, and any
remaining uncertainty. Do not update snapshots or assertions blindly.
