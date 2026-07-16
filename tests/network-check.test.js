const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const SCRIPT_PATH = path.join(PROJECT_ROOT, 'tools', 'network-check.ps1');
const LAUNCHER_PATH = path.join(PROJECT_ROOT, 'NETWORK-CHECK.bat');

test('network check produces a sanitized read-only report', {
  skip: process.platform !== 'win32',
}, () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'qulista-network-check-'));
  const reportPath = path.join(tempRoot, 'report.txt');
  try {
    const result = spawnSync('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy', 'Bypass',
      '-File', SCRIPT_PATH,
      '-Port', '45999',
      '-OutputPath', reportPath,
    ], {
      cwd: PROJECT_ROOT,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30_000,
    });

    assert.equal(result.status, 0, result.stderr);
    const report = fs.readFileSync(reportPath, 'utf8');
    assert.match(report, /QuLISTA Network Check/);
    assert.match(report, /RECOMMENDED URL/);
    assert.match(report, /SERVER LISTENER/);
    assert.match(report, /FIREWALL/);
    assert.match(report, /Test-NetConnection/);
    assert.doesNotMatch(report, /Bearer|Authorization|QULISTA_ACCESS_KEY|X-QuLISTA-Access-Key/i);

    const script = fs.readFileSync(SCRIPT_PATH, 'utf8');
    const launcher = fs.readFileSync(LAUNCHER_PATH, 'utf8');
    assert.doesNotMatch(script, /New-NetFirewallRule|Set-NetFirewallRule|Remove-NetFirewallRule/);
    assert.match(launcher, /network-check\.ps1/i);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
