'use strict';

const path = require('node:path');
const { createV2App } = require('./http/create-app');

const localMode = process.argv.includes('--local');
const port = Number(process.env.QULISTA_V2_PORT || process.env.PORT || 3200);
const host = localMode ? '127.0.0.1' : '0.0.0.0';
const dataDir = path.resolve(process.env.QULISTA_V2_DATA_DIR || path.join(__dirname, '..', 'data-v2'));
const accessKey = process.env.QULISTA_ACCESS_KEY || '';

const instance = createV2App({ dataDir, localMode, accessKey });
const server = instance.app.listen(port, host, () => {
  console.log(`QuLISTA v2 listening on http://${localMode ? '127.0.0.1' : 'localhost'}:${port}`);
  console.log(`Mode: ${localMode ? 'local' : 'network'}; data: ${dataDir}`);
});

function close(signal) {
  server.close(() => {
    instance.close();
    process.exit(signal ? 0 : 1);
  });
}

process.on('SIGINT', () => close('SIGINT'));
process.on('SIGTERM', () => close('SIGTERM'));
server.on('error', error => {
  console.error(`QuLISTA v2 failed: ${error.message}`);
  close();
});
