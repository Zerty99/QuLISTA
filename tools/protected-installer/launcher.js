'use strict';

const childProcess = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const EDITION = '__QULISTA_EDITION__';
const executablePath = path.resolve(process.execPath);
const installDirectory = path.dirname(executablePath);
const dataDirectory = process.env.QULISTA_DATA_DIR
  ? path.resolve(process.env.QULISTA_DATA_DIR)
  : path.join(installDirectory, 'data');
const keyFile = path.join(dataDirectory, '.network-access-key.dpapi');

function fail(message, error = null) {
  console.error(`[${EDITION}] ${message}`);
  if (error?.message) console.error(error.message);
  process.exitCode = 1;
}

function ensureRuntimeDirectories() {
  fs.mkdirSync(path.join(dataDirectory, 'logs'), { recursive: true });
  process.env.QULISTA_DATA_DIR = dataDirectory;
  process.env.QULISTA_EDITION = EDITION;
  process.chdir(installDirectory);
  process.title = EDITION;
}

function materializeKeyHelper() {
  const bundledPath = path.join(__dirname, 'tools', 'network-access-key.ps1');
  const helperDirectory = path.join(os.tmpdir(), 'QuLISTA', EDITION);
  const helperPath = path.join(helperDirectory, 'network-access-key.ps1');
  const bundled = fs.readFileSync(bundledPath);

  fs.mkdirSync(helperDirectory, { recursive: true });
  let current = null;
  try {
    current = fs.readFileSync(helperPath);
  } catch {}
  if (!current || !current.equals(bundled)) {
    const temporaryPath = `${helperPath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(temporaryPath, bundled);
    fs.rmSync(helperPath, { force: true });
    fs.renameSync(temporaryPath, helperPath);
  }
  return helperPath;
}

function runKeyHelper(copyToClipboard = false) {
  const helperPath = materializeKeyHelper();
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy', 'Bypass',
    '-File', helperPath,
    '-Path', keyFile,
  ];
  if (copyToClipboard) args.push('-CopyToClipboard');

  const result = childProcess.spawnSync('powershell.exe', args, {
    encoding: 'utf8',
    windowsHide: true,
    stdio: copyToClipboard ? ['ignore', 'inherit', 'inherit'] : ['ignore', 'pipe', 'pipe'],
  });
  if (result.error || result.status !== 0) {
    const detail = String(result.stderr || result.error?.message || '').trim();
    throw new Error(detail || 'Windows could not load the protected network access key.');
  }
  if (copyToClipboard) return '';

  const key = String(result.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || '';
  if (!/^[A-Za-z0-9_-]{32,}$/.test(key)) {
    throw new Error('The protected network access key is invalid.');
  }
  return key;
}

function openBrowser(port) {
  const url = `http://127.0.0.1:${port}`;
  const opened = childProcess.spawn('cmd.exe', ['/d', '/c', 'start', '', url], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  opened.unref();
}

function existingQuLista(port) {
  return new Promise(resolve => {
    const request = http.get({
      hostname: '127.0.0.1',
      port,
      path: '/api/auth/status',
      timeout: 1500,
    }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => {
        if (body.length < 65536) body += chunk;
      });
      response.on('end', () => {
        if (response.statusCode !== 200) {
          resolve('none');
          return;
        }
        try {
          const status = JSON.parse(body);
          if (typeof status.required !== 'boolean' || typeof status.authenticated !== 'boolean') {
            resolve('occupied');
            return;
          }
          if (status.edition && status.edition !== EDITION) {
            resolve('other');
            return;
          }
        } catch {
          resolve('occupied');
          return;
        }
        resolve('same');
      });
    });
    request.on('timeout', () => {
      request.destroy();
      resolve('none');
    });
    request.on('error', () => resolve('none'));
  });
}

function stopInstalledEdition() {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$target = [IO.Path]::GetFullPath($env:QULISTA_TARGET_EXE)',
    '$selfPid = [int]$env:QULISTA_SELF_PID',
    '$processes = @(Get-CimInstance Win32_Process | Where-Object {',
    '  $_.ProcessId -ne $selfPid -and $_.ExecutablePath -and',
    '  [IO.Path]::GetFullPath($_.ExecutablePath).Equals($target, [StringComparison]::OrdinalIgnoreCase)',
    '})',
    'foreach ($process in $processes) { Stop-Process -Id $process.ProcessId -Force }',
    '[Console]::Out.WriteLine($processes.Count)',
  ].join('\n');
  const result = childProcess.spawnSync('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy', 'Bypass',
    '-Command', script,
  ], {
    encoding: 'utf8',
    windowsHide: true,
    env: {
      ...process.env,
      QULISTA_TARGET_EXE: executablePath,
      QULISTA_SELF_PID: String(process.pid),
    },
  });
  if (result.error || result.status !== 0) {
    throw new Error(String(result.stderr || result.error?.message || '').trim() || 'Could not stop QuLISTA.');
  }
  console.log(`[${EDITION}] Зупинено процесів: ${String(result.stdout || '0').trim() || '0'}`);
}

async function main() {
  const args = new Set(process.argv.slice(2).map(value => String(value).toLowerCase()));
  if (args.has('--runtime-version')) {
    console.log(process.version);
    return;
  }

  ensureRuntimeDirectories();

  if (args.has('--copy-key')) {
    runKeyHelper(true);
    console.log(`[${EDITION}] Ключ доступу скопійовано в буфер обміну Windows.`);
    return;
  }
  if (args.has('--stop')) {
    stopInstalledEdition();
    return;
  }

  const port = Number(process.env.PORT || 3000);
  if (Number.isInteger(port) && port > 0 && port <= 65535) {
    const existingEdition = await existingQuLista(port);
    if (existingEdition === 'same') {
      openBrowser(port);
      console.log(`[${EDITION}] QuLISTA вже запущена. Відкриваю браузер.`);
      return;
    }
    if (existingEdition === 'other') {
      throw new Error(
        `Порт ${port} вже використовує інша версія QuLISTA. Зупиніть її або задайте інший PORT.`
      );
    }
    if (existingEdition === 'occupied') {
      throw new Error(`Порт ${port} вже використовує інша програма.`);
    }
  }

  if (!args.has('--local')) {
    process.env.QULISTA_ACCESS_KEY = runKeyHelper(false);
  }

  require('./server.js');
}

main().catch(error => fail('Не вдалося запустити QuLISTA.', error));
