# Blocked readiness TDD evidence

## RED

- `tests/blocked-status.test.js` initially failed because `blocked-status.js` did not exist.
- The server integration test initially returned no `readyForResort` field after dashboard update.
- The Playwright workflow initially could not find the new modal fields.
- Auto-close tests initially failed because the shared closure rule and dashboard refresh endpoint
  did not exist.

## GREEN

- Pure rules cover normalization, FSK container progress, exact dashboard QU matching,
  physical PTL preference, and reasons that must never auto-resolve.
- The server integration test proves a dashboard update persists `readyForResort` for all clients.
- Playwright covers the complete add/update/highlight workflow on desktop and modal bounds at
  1440x900, 768x1024, and 390x844.
- Closure rules prove that only a successful checked PTL can remove an entry, while errors and a QU
  found on another checked PTL preserve it. Server and browser tests verify removal plus the
  `auto_closed` history record.
