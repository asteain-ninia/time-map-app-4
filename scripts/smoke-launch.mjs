// ビルドしたアプリ（out/main/index.cjs）を SMOKE_TEST=1 で起動し、ウィンドウを表示せずに、
// 画面の読み込みまで進むかを確かめる。合格なら終了コード 0、不合格なら 0 以外。`npm run build` の
// 後に動かす。

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

const require = createRequire(import.meta.url);
const electronPath = require('electron');
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// userData を一時フォルダに分け、利用者の設定・診断ログ・GPU キャッシュを触らないようにする。
const userDataDir = mkdtempSync(join(tmpdir(), 'tmap-smoke-userdata-'));
process.on('exit', () => {
  try {
    rmSync(userDataDir, { recursive: true, force: true });
  } catch {
    // 後始末の失敗は結果に影響させない。
  }
});

const HARD_TIMEOUT_MS = 60_000;

const env = { ...process.env, SMOKE_TEST: '1' };
// Electron をアプリとして動かすため、この環境変数を外す。残っていると、`require('electron')` が
// パスの文字列を返し、`app` が無くなる。
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(
  electronPath,
  [
    '.',
    `--user-data-dir=${userDataDir}`,
    '--disable-gpu',
    '--no-sandbox',
    '--disable-software-rasterizer',
  ],
  { cwd: projectRoot, env, stdio: ['ignore', 'pipe', 'pipe'] },
);

let output = '';
const onData = (chunk) => {
  const text = chunk.toString();
  output += text;
  process.stdout.write(text);
};
child.stdout.on('data', onData);
child.stderr.on('data', onData);

const killTimer = setTimeout(() => {
  child.kill('SIGKILL');
  process.stderr.write(`\n[smoke-runner] FAIL: hard timeout after ${HARD_TIMEOUT_MS}ms\n`);
  process.exitCode = 1;
}, HARD_TIMEOUT_MS);

child.on('exit', (code) => {
  clearTimeout(killTimer);
  const passObserved = output.includes('[smoke] PASS');
  if (code === 0 && passObserved) {
    process.stdout.write('[smoke-runner] OK: launch path verified\n');
    process.exitCode = 0;
  } else {
    process.stderr.write(`[smoke-runner] FAIL: exitCode=${String(code)} passObserved=${String(passObserved)}\n`);
    process.exitCode = 1;
  }
});

child.on('error', (err) => {
  clearTimeout(killTimer);
  process.stderr.write(`[smoke-runner] FAIL: spawn error ${err.message}\n`);
  process.exitCode = 1;
});
