# Security Hardening TDD Evidence

## Source

Journeys were derived from the local codebase audit and historical runtime/UI evidence.
No external plan file was used.

## User Journeys

- As a local operator, I can run QuLISTA on one PC without entering a network key.
- As an authorized LAN user, I must enter the shared key before reading or changing data.
- As an operator, I cannot download runtime data, logs, backups, or browser profiles through the web server.
- As an operator, malformed input or a failed disk write produces a truthful HTTP error.
- As a mobile user, I can reach header actions and every primary tab without layout clipping.
- As an operator with invalid SISU authorization, one failed discovery stops the bulk refresh.

## RED Evidence

Command: `npm test`

Initial result: 1 pass, 7 failures. The failures demonstrated missing security headers,
public `package.json` and `data/` access, absent LAN authentication, invalid collection
payload acceptance, missing auth-status behavior, and network startup without a key.

Command: `npm run test:ui`

Initial browser result: 9 failures caused by an offline-incompatible Google Fonts import
blocked by CSP. A later full run exposed an initialization race on mobile; tab interaction
could begin before event handlers were attached.

## GREEN Evidence

| Guarantee | Test | Type | Result |
| --- | --- | --- | --- |
| UI shell has security headers | `serves the application shell with security headers` | integration | PASS |
| Project, data, and browser profile files return 404 | `does not expose project, data, or browser-profile files` | integration | PASS |
| Missing/wrong LAN keys are rejected | `rejects missing and incorrect access keys` | integration | PASS |
| Local mode bypasses LAN authentication | `local mode keeps API access local without requiring a key` | integration | PASS |
| Network mode refuses a weak/missing key | `network mode refuses to start...` | integration | PASS |
| Invalid and malformed JSON returns HTTP 400 | collection and malformed JSON tests | integration | PASS |
| Unsafe proxy targets are rejected before network I/O | `rejects unsafe proxy targets...` | integration | PASS |
| Disk write failure returns HTTP 500 | `returns HTTP 500 when an atomic data write fails` | integration | PASS |
| LAN login survives reload in the current tab | LAN access Playwright test | E2E | PASS |
| Tabs work by pointer and keyboard | primary tabs Playwright test | E2E | PASS |
| Header controls remain inside all tested viewports | layout Playwright test | E2E | PASS |
| SISU 403 stops bulk refresh | dashboard authorization Playwright test | E2E | PASS |

Validation commands:

```text
npm run check
npm test
npm run test:ui
npm audit --audit-level=high
```

## Coverage And Known Gaps

The security boundary and critical UI shell have integration/E2E coverage. Numeric 80%
coverage for the legacy monolithic `app.js` is not currently meaningful because most code
runs only in a browser and was not structured for instrumentation. Remaining high-value
gaps are detailed runner/assignment mutations, import/export edge cases, and a real SISU
contract fixture for 200/403/409 response parsing.

The directory is not a Git repository, so no RED/GREEN checkpoint commits were created.
