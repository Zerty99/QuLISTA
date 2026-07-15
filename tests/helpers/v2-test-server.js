'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createV2App } = require('../../v2/http/create-app');

const port = Number(process.env.PORT || 3200);
const base = path.resolve(process.cwd(), 'test-results');
fs.mkdirSync(base, { recursive: true });
const dataDir = fs.mkdtempSync(path.join(base, 'v2-runtime-'));
const instance = createV2App({
  dataDir,
  localMode: true,
  sisuClient: {
    async refresh() {
      const refreshedAt = new Date().toISOString();
      return {
        observedAt: refreshedAt,
        stable: true,
        parking: [{
          sourceKey: 'runner:PK0088A:QU0000000088', pc: 'PK0088A', qu: 'QU88',
          parkingPhase: 'CONSOLIDATED', containersTotal: 2, parkedContainers: 2,
          containersInTransit: 0, containersInWay: 0, observedAt: refreshedAt,
        }],
        dashboard: [
          { ptl: 'PTL005A', status: 'empty', checkStatus: 'success', observedAt: refreshedAt },
          { ptl: 'PTL088A', qu: 'QU88', status: 'active', checkStatus: 'success', observedAt: refreshedAt },
        ],
      };
    },
  },
});
const observedAt = new Date().toISOString();
instance.workspace.replaceRuntimeEvidence({
  observedAt,
  refresh: { status: 'ok', observedAt },
  parking: [{
    qu: 'QU1',
    parkingPhase: 'CONSOLIDATED',
    containersTotal: 2,
    parkedContainers: 2,
    containersInTransit: 0,
    containersInWay: 0,
    observedAt,
  }],
  dashboard: [
    { ptl: 'PTL005A', status: 'empty', checkStatus: 'success', observedAt },
    { ptl: 'PTL006A', qu: 'QU6', status: 'active', checkStatus: 'success', observedAt, sorted: 12, total: 40 },
  ],
});

const server = instance.app.listen(port, '127.0.0.1');
function close() {
  server.closeAllConnections?.();
  server.close(() => {
    instance.close();
    process.exit(0);
  });
}
process.on('SIGTERM', close);
process.on('SIGINT', close);
