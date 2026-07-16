const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const SCRIPT_PATH = path.join(PROJECT_ROOT, 'tools', 'network-access-key.ps1');
const START_PATH = path.join(PROJECT_ROOT, 'START.bat');
const COPY_PATH = path.join(PROJECT_ROOT, 'COPY-ACCESS-KEY.bat');

function runKeyScript(keyPath) {
  return spawnSync('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy', 'Bypass',
    '-File', SCRIPT_PATH,
    '-Path', keyPath,
  ], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    windowsHide: true,
  });
}

test('Windows launcher key is generated once and stored only as DPAPI ciphertext', {
  skip: process.platform !== 'win32',
}, () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'qulista-access-key-'));
  const keyPath = path.join(tempRoot, 'network-access-key.dpapi');
  try {
    const first = runKeyScript(keyPath);
    assert.equal(first.status, 0, first.stderr);
    const firstKey = first.stdout.trim();
    assert.match(firstKey, /^[A-Za-z0-9_-]{32,}$/);

    const encrypted = fs.readFileSync(keyPath, 'utf8').trim();
    assert.ok(encrypted.length > 0);
    assert.equal(encrypted.includes(firstKey), false);

    const second = runKeyScript(keyPath);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(second.stdout.trim(), firstKey);

    const loaderPath = path.join(tempRoot, 'loader.bat');
    fs.writeFileSync(loaderPath, [
      '@echo off',
      'setlocal',
      'set "QULISTA_ACCESS_KEY="',
      `for /f "usebackq delims=" %%k in (\`powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${SCRIPT_PATH}" -Path "${keyPath}"\`) do set "QULISTA_ACCESS_KEY=%%k"`,
      'if not defined QULISTA_ACCESS_KEY exit /b 3',
      'echo %QULISTA_ACCESS_KEY%',
    ].join('\r\n'), 'utf8');
    const loader = spawnSync('cmd.exe', ['/d', '/s', '/c', loaderPath], {
      cwd: PROJECT_ROOT,
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.equal(loader.status, 0, loader.stderr);
    assert.equal(loader.stdout.trim(), firstKey);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('network launchers never print the key and provide an explicit clipboard action', () => {
  const startLauncher = fs.readFileSync(START_PATH, 'utf8');
  const copyLauncher = fs.readFileSync(COPY_PATH, 'utf8');

  assert.match(startLauncher, /network-access-key\.ps1/i);
  assert.doesNotMatch(startLauncher, /echo[^\r\n]*%QULISTA_ACCESS_KEY%/i);
  assert.match(copyLauncher, /-CopyToClipboard/i);
  assert.match(copyLauncher, />nul/i);
  assert.doesNotMatch(copyLauncher, /echo[^\r\n]*%QULISTA_ACCESS_KEY%/i);
});
