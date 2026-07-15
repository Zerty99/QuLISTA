# QuLISTA v2 Portable

This package is an isolated QuLISTA v2 runtime. It does not contain QuLISTA v1
program files, live data, SISU captures, credentials, or test artifacts.

## Start

- `START-LOCAL.bat` runs on this PC only at `http://127.0.0.1:3200`.
- `START-NETWORK.bat` listens on the LAN and prints a new temporary access key
  for that server session. Keep the console window open.
- Press `Ctrl+C` in the console to stop the server cleanly.

Operational state is stored in `data-v2/qulista-v2.db`. Back up the complete
`data-v2` directory only while QuLISTA v2 is stopped.

SISU Bearer values and the network access key stay session-scoped and are not
written to `data-v2`.

## Migration and rollback

Import a validated QuLISTA v1 JSON export from Settings only into an empty v2
database. Routine polling history and raw captures are intentionally excluded.

QuLISTA v1 remains separate. To roll back, stop v2 and start the existing v1
installation. Do not copy `data-v2` over v1 `data/`, and do not copy v1 `data/`
into this package.
