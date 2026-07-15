'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

test('v2 portable builder emits an isolated allowlisted runtime without live or v1 data', () => {
  const outputName = `v2-portable-test-${process.pid}-${Date.now()}`;
  const outputPath = path.join(ROOT, '_build', outputName);
  try {
    const result = spawnSync('powershell.exe', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass',
      '-File', path.join(ROOT, 'tools', 'build-v2-portable.ps1'),
      '-OutputName', outputName,
      '-SkipDependencies',
    ], { cwd: ROOT, encoding: 'utf8', timeout: 60_000 });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);

    for (const relative of [
      'node/node.exe', 'v2/server.js', 'v2/domain/workflows.js', 'v2/domain/missing-skus.js',
      'v2/infrastructure/store.js', 'v2/infrastructure/sisu-client.js',
      'v2/application/workspace.js', 'v2/application/v1-import.js',
      'v2/http/create-app.js', 'v2/public/index.html', 'v2/public/app.js', 'v2/public/style.css',
      'package.json', 'START-LOCAL.bat', 'START-NETWORK.bat', 'README.md', 'BUILD-MANIFEST.json', 'data-v2',
    ]) assert.equal(fs.existsSync(path.join(outputPath, relative)), true, `missing ${relative}`);

    for (const forbidden of ['server.js', 'app.js', 'data', '.env', 'tests', 'tools']) {
      assert.equal(fs.existsSync(path.join(outputPath, forbidden)), false, `forbidden ${forbidden}`);
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(outputPath, 'BUILD-MANIFEST.json'), 'utf8'));
    assert.equal(manifest.schemaVersion, 1);
    assert.equal(manifest.files.some(item => item.path.includes('data')), false);
    assert.equal(manifest.files.every(item => /^[a-f0-9]{64}$/.test(item.sha256)), true);
  } finally {
    const resolved = path.resolve(outputPath);
    const buildRoot = path.resolve(ROOT, '_build') + path.sep;
    if (resolved.startsWith(buildRoot)) fs.rmSync(resolved, { recursive: true, force: true });
  }
});
