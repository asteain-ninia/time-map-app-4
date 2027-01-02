import { mkdirSync } from 'node:fs';
import { readdir, readFile, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  screen,
  session,
  type MenuItemConstructorOptions,
} from 'electron';

import { MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH } from '../../domain/window-constants';
import {
  appendDiagnosticLog,
  createAutoSaveScheduler,
  DEFAULT_AUTO_SAVE_INTERVAL_MS,
  DEFAULT_DIAGNOSTIC_LOG_GENERATIONS,
  nodeAppPrefsFs,
  nodeCopyBackup,
  nodeDiagnosticLogFs,
  deflateInThreadPool,
  nodeFsOps,
  readAppPrefs,
  serialAppPrefsWriter,
  type AppPrefsEnv,
  type SerialAppPrefsWriter,
  pruneDiagnosticLogs,
} from '../io';
import type { DiagnosticLogEnv, SaveEnv } from '../io';
import { errorText } from '../io/write-failure';
import {
  devToolsBindingEnabled,
  installApplicationMenu,
  isDevToolsChord,
  type ApplicationMenuApi,
} from './app-menu';
import { readDevEnv } from './dev-env';
import { isHeadlessRun, shouldWatchParentProcess, windowRevealAction, type HeadlessFlags } from './headless-window';
import { isProcessAlive, startParentWatch } from './parent-watch';
import { installProcessErrorLog, installUncaughtExceptionNotice, rendererGoneRecord } from './process-error-log';
import { isAllowedNavigation, isTrustedDevServerUrl } from './renderer-entry';
import { CLOSE_DECISION, createCloseGuardHub } from './close-guard';
import { CLOSE_GUARD_LOG } from './close-guard-log';
import {
  registerIpcHandlers,
  restoreAutoSaveConfig,
  type CurrentPathRef,
  type IssuedBackup,
  type IpcDeps,
  type LoadCommitCounterRef,
  type PendingLoadEntry,
  type PendingLoadPathRef,
} from './ipc-handlers';
import { createNativeDialogs } from './native-dialogs';
import { blockSpellCheckDownloads, disableProxyLookup } from './offline-network';
import { acquireSingleInstanceLock, revealWindow } from './single-instance';
import { IPC_CHANNEL, type AutoSaveConfig, type DiagnosticLogRecord } from '../ipc/contract';
import { e2eHarnessAdditionalArguments } from '../ipc/e2e-harness';
import { installE2eMainProbe } from './e2e-main-probe';
import { SHELL_MAIN_STRINGS } from './strings';

// メインプロセスの入口。Electron の実物を、ほかのモジュールへ渡す。

// 開発と検査のための環境変数。配布版では 1 つも読まない（dev-env.ts）。
const DEV_ENV = readDevEnv(process.env, app.isPackaged);

// スモークテスト（SMOKE_TEST=1）。起動して画面を読み込めるかだけを確かめ、結果を終了コードで返す。
const SMOKE_TEST = DEV_ENV.smokeTest;
const SMOKE_TIMEOUT_MS = 30_000;

// E2E テスト（E2E_TEST=1）。Playwright が実際のアプリを操作する。スモークテストと異なり、自動では
// 終了しない。sandbox などのセキュリティ設定は緩和しない。
const E2E_TEST = DEV_ENV.e2eTest;

// E2E_OFFSCREEN=1 はウィンドウを出さないだけで、検査用の入口は開けない。本番と同じ起動で入口が
// 開かないことを確かめる `e2e/production-harness-absent.spec.ts` が使う。
const E2E_OFFSCREEN = DEV_ENV.e2eOffscreen;

const HEADLESS_FLAGS: HeadlessFlags = {
  e2eTest: E2E_TEST,
  smokeTest: SMOKE_TEST,
  e2eOffscreen: E2E_OFFSCREEN,
};

// 「名前を付けて保存」の保存先。Playwright は OS の画面を操作できないので、環境変数で渡す。
// E2E_TEST=1 のときだけ読む。
const E2E_SAVE_AS_PATH = DEV_ENV.e2eSaveAsPath;

// 「開く」で選んだことにするファイル。同じく E2E_TEST=1 のときだけ読む。
const E2E_OPEN_PATH = DEV_ENV.e2eOpenPath;

// アプリの表示名を gimoza にする。`app.getName()` の既定値は package.json の `name`（開発の
// 名前）で、画面の `alert()` や macOS のメニューに出てしまう。
//
// 名前を変えると、userData の場所も `%APPDATA%/gimoza` へ変わり、設定やログが消えたように見える。
// そこで、変える前の場所を控え、変えた後に戻す。場所を直書きしないのは、E2E とスモークテストが
// `--user-data-dir` で別の場所を渡すため。`app.setPath` は無いフォルダを渡すと例外になるので、
// 先に作る。
//
// package.json の `productName` は使わない。起動した時点で場所が変わっていて、
// 元の場所が分からない。
const APP_DISPLAY_NAME = 'gimoza';
const resolvedUserDataPath = app.getPath('userData');
mkdirSync(resolvedUserDataPath, { recursive: true });
app.setPath('userData', resolvedUserDataPath);
app.setName(APP_DISPLAY_NAME);

disableProxyLookup(app.commandLine);

// E2E だけ、テストの実行が強制終了されたら自分も終わる。しないと、見えないウィンドウのプロセスが
// 残る。
if (shouldWatchParentProcess(HEADLESS_FLAGS)) {
  const parentPid = process.ppid;
  startParentWatch({
    isParentAlive: () => isProcessAlive(parentPid, (pid, signal) => process.kill(pid, signal)),
    onParentGone: () => {
      app.exit(0);
    },
    setInterval: (run, ms) => setInterval(run, ms).unref(),
    clearInterval: (handle) => {
      clearInterval(handle);
    },
  });
}

// アプリの多重起動を防ぐ（./single-instance）。E2E とスモークテストでは、同じ userData を使う
// 起動同士が互いに終了させてしまうため、ロックを取得しない。
const shouldBootApp = acquireSingleInstanceLock({
  app,
  skipLock: E2E_TEST || SMOKE_TEST || E2E_OFFSCREEN,
  // 2 つ目が起動されたら、1 つ目のウィンドウを前に出す。渡されたファイルは開かない。
  onSecondInstance: () => {
    const primary = BrowserWindow.getAllWindows()[0];
    if (primary !== undefined) revealWindow(primary);
  },
  log: (message) => {
    console.warn(message);
  },
});

function smokeFail(reason: string): void {
  console.error(`[smoke] FAIL: ${reason}`);
  app.exit(1);
}

function smokePass(): void {
  console.log('[smoke] PASS: window created, preload loaded, renderer finished load under sandbox');
  app.exit(0);
}

function attachSmokeProbes(window: BrowserWindow): void {
  // 起動できたかを確かめる。`ready-to-show` は、ウィンドウを出さないと来ないことがあるので、
  // `did-finish-load` を待つ。
  const timer = setTimeout(() => {
    smokeFail(`timed out after ${String(SMOKE_TIMEOUT_MS)}ms before did-finish-load`);
  }, SMOKE_TIMEOUT_MS);

  // どれかが来たら、起動に失敗している。
  window.webContents.on('did-fail-load', (_event, errorCode, errorDescription) => {
    clearTimeout(timer);
    smokeFail(`did-fail-load code=${String(errorCode)} desc=${errorDescription}`);
  });
  window.webContents.on('preload-error', (_event, preloadPath, error) => {
    clearTimeout(timer);
    smokeFail(`preload-error path=${preloadPath} error=${error.message}`);
  });
  window.webContents.on('render-process-gone', (_event, details) => {
    clearTimeout(timer);
    smokeFail(`render-process-gone reason=${details.reason}`);
  });
  window.webContents.on('console-message', ({ level, message }) => {
    if (level === 'error') {
      clearTimeout(timer);
      smokeFail(`renderer console error: ${message}`);
    }
  });

  window.webContents.on('did-finish-load', () => {
    clearTimeout(timer);
    smokePass();
  });
}

// 終了の確認。判断は `./close-guard` にあり、ここでは Electron の実物を渡す。`ipcMain.handle` は
// チャネルごとに 1 回しか登録できないので、全体で 1 つにする。
const closeGuardHub = createCloseGuardHub({
  newRequestId: () => randomUUID(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (timer) => {
    clearTimeout(timer as NodeJS.Timeout);
  },
  log: (message) => {
    logCloseGuard(message);
  },
});

/** 終了の確認の記録を、コンソールと診断ログに書く。書けなくても、閉じる判断には影響させない。 */
function logCloseGuard(message: string): void {
  console.warn(message);
  writeMainDiagnostic({
    level: 'warning',
    message,
    recordedAtMs: Date.now(),
    context: { summary: 'close-guard' },
  });
}

/** メインプロセス側の記録を診断ログに書く。書けなくても、ほかの動作に影響させない。 */
function writeMainDiagnostic(record: DiagnosticLogRecord): void {
  const env = diagnosticLogEnv;
  if (env === undefined) return;
  void appendDiagnosticLog(env, record).catch(() => undefined);
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    // ドメイン層の共有定数による最小サイズ 800×600。
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    // OS のメニューバーを隠す。アプリの中に自前のものがある。メニューの残る macOS のほかでは、
    // 念のため。
    autoHideMenuBar: true,
    show: false,
    // Electron 45 では、画面倍率が 1.25 の場合、オフスクリーン描画のウィンドウが指定より 2px 大きく
    // 作成される。この設定にすると指定したサイズになる（実測）。
    ...(isHeadlessRun(HEADLESS_FLAGS) ? { thickFrame: false } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      // 画面の側から Node を使えないようにする。
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // E2E とスモークテストではオフスクリーン描画を行う。倍率は画面の設定に合わせる。Electron 42
      // 以降は指定しないと 1 倍になり、`--force-device-scale-factor` を使う検査が機能しない。
      ...(isHeadlessRun(HEADLESS_FLAGS)
        ? { offscreen: { deviceScaleFactor: screen.getPrimaryDisplay().scaleFactor } }
        : {}),
      // E2E の印。本番では空なので、preload は何も公開しない（`src/shell/ipc/e2e-harness.ts`）。
      additionalArguments: [...e2eHarnessAdditionalArguments(E2E_TEST)],
    },
  });

  if (SMOKE_TEST) {
    attachSmokeProbes(window);
  }

  // 未保存の確認をせずに閉じないようにする。ウィンドウごとに付け、'closed' で外す。
  const closeGuard = closeGuardHub.attach({
    requestGuard: (requestId) => {
      window.webContents.send(IPC_CHANNEL.CloseRequest, requestId);
    },
    closeWindow: () => {
      window.close();
    },
    quitApp: () => {
      app.quit();
    },
    // 画面が残っているかだけを見る。返事ができるかは、ACK で確かめる。
    rendererReachable: () =>
      !window.isDestroyed() &&
      !window.webContents.isDestroyed() &&
      !window.webContents.isCrashed(),
    // 返事が、このウィンドウから来たものかを確かめるために使う。
    senderId: () => window.webContents.id,
    // ACK が来ないとき（画面が固まったなど）に出す、OS の確認の画面。既定は「キャンセル」。
    //
    // E2E とスモークテストでは、だれも押せずに止まるので、すぐ true を返す。
    confirmUnresponsiveClose: async () => {
      if (E2E_TEST || SMOKE_TEST) return true;
      const { response } = await dialog.showMessageBox(window, {
        type: 'warning',
        buttons: [SHELL_MAIN_STRINGS.unresponsiveCancel, SHELL_MAIN_STRINGS.unresponsiveQuit],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        title: SHELL_MAIN_STRINGS.unresponsiveTitle,
        message: SHELL_MAIN_STRINGS.unresponsiveMessage,
        detail: SHELL_MAIN_STRINGS.unresponsiveDetail,
      });
      // 0 がキャンセル、1 が終了する。
      return response === 1;
    },
  });
  window.on('close', (event) => {
    if (closeGuard.onCloseAttempt() === CLOSE_DECISION.Block) {
      event.preventDefault();
    }
  });
  // 再読み込みが始まると、問い合わせの返事は来ない。閉じずに、問い合わせをやめる。
  window.webContents.on('did-start-loading', () => {
    closeGuard.noteRendererReloading();
  });
  // 終了確認中に画面がクラッシュした場合、未保存の編集はすでに失われているため閉じる。
  // 確認中でなければ閉じない。クラッシュの理由は診断ログに残す。
  window.webContents.on('render-process-gone', (_event, details) => {
    const record = rendererGoneRecord(details, Date.now());
    if (record !== undefined) writeMainDiagnostic(record);
    closeGuard.noteRendererGone();
  });
  window.on('closed', () => {
    closeGuard.dispose();
  });

  // E2E とスモークテストでは出さない。出すと、利用者の作業中にフォーカスを奪う（開発ガイド§5.66）。
  if (windowRevealAction(HEADLESS_FLAGS) === 'show') {
    window.on('ready-to-show', () => {
      window.show();
    });
  }

  // 開発時は開発サーバーを、それ以外ではアプリ内の HTML を読み込む。開発サーバーの URL は
  // ローカルのものだけを許可する。環境変数が書き換えられても、外部ページに preload を渡さないため。
  const devServerUrl = isTrustedDevServerUrl(DEV_ENV.rendererUrl) ? DEV_ENV.rendererUrl : undefined;

  // 新しいウィンドウは開かせない。ページ遷移は開発サーバーの再読み込みだけを許可する。ファイルを
  // 想定外の場所にドロップしたとき、アプリの画面が置き換わるのを防ぐ。
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigation(url, devServerUrl)) {
      event.preventDefault();
    }
  });

  // このウィンドウを、IPC を呼んでよい送信元に加える。'closed' では webContents がもう無いので、
  // id は先に取っておく。
  const senderId = window.webContents.id;
  trustedSenderIds.add(senderId);
  window.on('closed', () => {
    trustedSenderIds.delete(senderId);
  });

  // 開発のときだけ、DevTools をキーで開けるようにする。
  if (devToolsBindingEnabled(devServerUrl)) {
    window.webContents.on('before-input-event', (_event, input) => {
      if (isDevToolsChord(input)) {
        window.webContents.toggleDevTools();
      }
    });
  }

  if (devServerUrl !== undefined) {
    void window.loadURL(devServerUrl);
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

// IPC の関数に、Electron とファイルの実物を渡す。処理は `./ipc-handlers` にある。
let currentDocumentPath: string | undefined;

/** IPC を呼んでよい webContents の id。このアプリのウィンドウだけが入る。 */
const trustedSenderIds = new Set<number>();

/**
 * 読み込み済みだが、まだ保存先に確定していないファイル。画面からトークンが返ってきたら
 * {@link currentDocumentPath} に設定する。修復を中止したときは、次の読み込みまでここに残るだけで
 * 保存には使われない。
 */
let pendingLoadPathEntry: PendingLoadEntry | undefined;

/**
 * 読み込みで保存先が変わるたびに増やす。保存の間に増えていたら、その保存は `currentPath` を
 * 変えない。後から開いたファイルの保存先を、元に戻さないため。
 */
let loadCommitCount = 0;

/**
 * 世代一覧で画面へ渡した id の対応表と、世代から開いた際の元ファイル。元ファイルは、保存先が
 * 未設定の間、世代一覧の対象と「名前を付けて保存」の既定名に使う。
 */
let issuedBackups: ReadonlyMap<string, IssuedBackup> = new Map();
/** 世代の一覧を閉じるたびに増やす。後から届いた一覧を残さないため（B1544）。 */
let backupChoiceCount = 0;
let restoredSourcePath: string | undefined;
/** 世代一覧の対象候補となるファイル（開けなかったもの、または画面で選んだもの）と、数えた地物数の控え。 */
let backupSourceCandidate: string | undefined;
/** いま出している世代の一覧の基準ファイル。 */
let listedBackupSourcePath: string | undefined;
const backupFeatureMemo = new Map<string, number | null>();

/** 診断ログの書き込み先。`wireIpc` が起動時に設定する。設定されるまでは、ファイルに書かない。 */
let diagnosticLogEnv: DiagnosticLogEnv | undefined;
// IPC の設定書き込みの単一のキュー。ウィンドウが消えた後も、実際のアプリ終了まで主が保持する。
let appPrefsWriter: SerialAppPrefsWriter | undefined;
let prefsQuitPhase: 'idle' | 'waiting' | 'released' = 'idle';

function buildSaveEnv(): SaveEnv {
  return {
    deflate: deflateInThreadPool,
    atomicFs: nodeFsOps,
    backupFs: {
      // アプリが止まらないよう、非同期で行う。
      listDir: (dir) => readdir(dir),
      copyFile: nodeCopyBackup,
      remove: async (path) => {
        await rm(path, { force: true });
      },
      modifiedAt: async (path) => {
        try {
          return (await stat(path)).mtimeMs;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
          throw error;
        }
      },
    },
    now: () => Date.now(),
    token: () => randomUUID(),
    splitPath: (fullPath) => ({ dir: dirname(fullPath), name: basename(fullPath) }),
    joinPath: (dir, name) => join(dir, name),
  };
}

/** 診断ログの書き込み先を作る。`userData/logs` に 1 日 1 ファイルで書き、古いものから消す。 */
function buildDiagnosticLogEnv(): DiagnosticLogEnv {
  return {
    fs: nodeDiagnosticLogFs,
    dir: join(app.getPath('userData'), 'logs'),
    now: () => new Date(),
    keepGenerations: DEFAULT_DIAGNOSTIC_LOG_GENERATIONS,
  };
}

/** 起動途中では IPC やログの接続が済んでいないこともある。記録と通知を試みたあと終了する。 */
async function finishFailedStartup(error: unknown): Promise<void> {
  try {
    const cause = (error instanceof Error ? error.stack : undefined) ?? errorText(error);
    // ログの置き場を作れない場合も、標準エラー出力には残す。
    console.error(SHELL_MAIN_STRINGS.logStartupFailure, cause);
    try {
      await appendDiagnosticLog(diagnosticLogEnv ?? buildDiagnosticLogEnv(), {
        level: 'error',
        message: SHELL_MAIN_STRINGS.logStartupFailure,
        recordedAtMs: Date.now(),
        context: { cause },
      });
    } catch {
      // ログの置き場も作れない場合がある。知らせと終了を続ける。
    }
    if (!isHeadlessRun(HEADLESS_FLAGS)) {
      try {
        dialog.showErrorBox(SHELL_MAIN_STRINGS.startupFailureTitle, SHELL_MAIN_STRINGS.startupFailureMessage);
      } catch {
        // 知らせも出せない場合がある。終了は下で必ず行う。
        console.error(SHELL_MAIN_STRINGS.startupFailureMessage);
      }
    }
  } finally {
    if (SMOKE_TEST) smokeFail(SHELL_MAIN_STRINGS.logStartupFailure);
    else app.quit();
  }
}

function wireIpc(): void {
  const currentPath: CurrentPathRef = {
    get: () => currentDocumentPath,
    set: (path) => {
      currentDocumentPath = path;
    },
  };

  // トークンは推測できない値にする。`LoadResponse.commitToken` を受け取った画面だけが、保存先を
  // 変えられる。
  const pendingLoadPath: PendingLoadPathRef = {
    get: () => pendingLoadPathEntry,
    set: (entry) => {
      pendingLoadPathEntry = entry;
    },
  };

  // 保存と読み込みの確定の両方が使う。
  const loadCommitCounter: LoadCommitCounterRef = {
    get: () => loadCommitCount,
    bump: () => {
      loadCommitCount += 1;
    },
  };

  // 画面からの診断ログをファイルへ出力するよう接続する。古いログは起動時に 1 回削除する。
  // 削除できなくても起動は継続する。
  diagnosticLogEnv = buildDiagnosticLogEnv();
  // アプリ側の設定ファイルの置き場（userData 直下の 1 ファイル）。
  const appPrefsEnv: AppPrefsEnv = { fs: nodeAppPrefsFs, userDataDir: app.getPath('userData') };
  // 設定の書き込みは 1 件ずつ行う。同時に行うと、先の変更が消える。
  const writeAppPrefsInOrder = serialAppPrefsWriter(appPrefsEnv);
  appPrefsWriter = writeAppPrefsInOrder;
  const logEnv = diagnosticLogEnv;
  installProcessErrorLog(process, writeMainDiagnostic, Date.now);
  // 画面を出さない実行（E2E）では、通知ウィンドウも出さず、標準エラー出力に書く。
  if (isHeadlessRun(HEADLESS_FLAGS)) {
    process.on('uncaughtException', (error) => console.error(error));
  } else {
    installUncaughtExceptionNotice(process, (title, message) => dialog.showErrorBox(title, message));
  }
  void pruneDiagnosticLogs(logEnv);

  // 自動保存の時刻が来たら、画面側に保存を依頼する。中身は画面側が保持している。
  const scheduler = createAutoSaveScheduler(() => {
    const target = BrowserWindow.getAllWindows()[0];
    if (target !== undefined) {
      target.webContents.send(IPC_CHANNEL.AutoSaveTick);
    }
  });
  let autoSaveIntervalMs = DEFAULT_AUTO_SAVE_INTERVAL_MS;
  scheduler.reconfigure(autoSaveIntervalMs);

  // 設定ファイルを読めるまでは undefined のままにし、保存で古い世代を消さない。
  let maxGenerations: number | undefined;

  const applyAutoSaveConfig = (config: AutoSaveConfig): void => {
    autoSaveIntervalMs = config.intervalMs;
    scheduler.reconfigure(config.intervalMs);
    maxGenerations = config.maxGenerations;
  };

  // E2E だけ、メインプロセスの変数を読めるようにする（`e2e/shared-launch.ts`）。
  if (E2E_TEST) {
    installE2eMainProbe(globalThis, {
      read: () => ({
        currentDocumentPath: currentDocumentPath ?? null,
        pendingLoadPath: pendingLoadPathEntry?.path ?? null,
        loadCommitCount,
        issuedBackupCount: issuedBackups.size,
        restoredSourcePath: restoredSourcePath ?? null,
        backupSourceCandidate: backupSourceCandidate ?? null,
        backupFeatureMemoSize: backupFeatureMemo.size,
        trustedSenderCount: trustedSenderIds.size,
        autoSaveIntervalMs,
        autoSaveRunning: scheduler.isRunning(),
        maxGenerations: maxGenerations ?? null,
        closeGuard: closeGuardHub.inspect(),
      }),
      rearmAutoSaveTimer: () => {
        scheduler.reconfigure(autoSaveIntervalMs);
      },
    });
  }

  const deps: IpcDeps = {
    registrar: (channel, handler) => {
      // 契約の関数の型と Electron の型は一致しないが、呼び出し方は同じなので、ここで型変換する。
      ipcMain.handle(channel, handler as Parameters<typeof ipcMain.handle>[1]);
    },
    // 親のウィンドウを渡し、閉じるまで地図を操作できないようにする。
    dialog: createNativeDialogs<BrowserWindow>({
      port: {
        showOpenDialog: (owner, request) =>
          owner === undefined
            ? dialog.showOpenDialog({ ...request })
            : dialog.showOpenDialog(owner, { ...request }),
        showSaveDialog: (owner, request) =>
          owner === undefined
            ? dialog.showSaveDialog({ ...request })
            : dialog.showSaveDialog(owner, { ...request }),
      },
      owner: () => BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0],
      platform: process.platform,
      // F2: E2E のときだけ、ネイティブダイアログの代わりに指定されたパスを返す。
      e2eSaveAsPath: E2E_SAVE_AS_PATH,
      e2eOpenPath: E2E_OPEN_PATH,
    }),
    readFile: {
      readFile: (path) => readFile(path),
      // 画像を読む前に、大きさを調べる。
      statSize: (path) => stat(path).then((s) => s.size),
      // 世代の地物数キャッシュのキー（パス・サイズ・更新時刻）。
      statInfo: (path) => stat(path).then((s) => ({ size: s.size, mtimeMs: s.mtimeMs })),
    },
    saveEnv: buildSaveEnv(),
    currentPath,
    pendingLoadPath,
    newLoadToken: () => randomUUID(),
    loadCommitCounter,
    backupChoiceCounter: {
      get: () => backupChoiceCount,
      bump: () => {
        backupChoiceCount += 1;
      },
    },
    backupListing: {
      get: () => issuedBackups,
      set: (listing) => {
        issuedBackups = listing;
      },
    },
    restoredSource: {
      get: () => restoredSourcePath,
      set: (path) => {
        restoredSourcePath = path;
      },
    },
    sourceCandidate: {
      get: () => backupSourceCandidate,
      set: (path) => {
        backupSourceCandidate = path;
      },
    },
    listedBackupSource: {
      get: () => listedBackupSourcePath,
      set: (path) => {
        listedBackupSourcePath = path;
      },
    },
    backupFeatureMemo,
    applyAutoSaveConfig,
    get maxGenerations(): number | undefined {
      return maxGenerations;
    },
    appendDiagnosticLog: (record) => appendDiagnosticLog(logEnv, record),
    // アプリ全体の設定。
    readAppPrefs: () => readAppPrefs(appPrefsEnv),
    writeAppPrefs: writeAppPrefsInOrder,
    // 閉じてよいかの答えを、終了の確認へ渡す。
    acceptCloseVerdict: (payload, senderId) => {
      closeGuardHub.acceptVerdict(payload, senderId);
    },
    // ACK を、終了の確認へ渡す。
    acceptCloseAck: (payload, senderId) => {
      closeGuardHub.acceptAck(payload, senderId);
    },
    // このアプリのウィンドウからの呼び出しだけを受ける。
    isTrustedSender: (senderId) => trustedSenderIds.has(senderId),
  };

  registerIpcHandlers(deps);
  // 以前設定した自動保存の間隔と世代数を、起動時に読み込んで適用する。読み込めなければ 5 分間隔で
  // 動作させ、次回の保存時に再度読み込む。
  void restoreAutoSaveConfig(deps);
}

/**
 * {@link installApplicationMenu} に Electron の `Menu` を渡す。最初のウィンドウを作る前に呼ぶ。
 * 既定のメニューがあると、Ctrl+R・Ctrl+W・Ctrl+0 などが画面に届かない（`app-menu.ts`）。
 */
function wireApplicationMenu(): void {
  const menuApi: ApplicationMenuApi<Menu> = {
    // 役割の名前だけの一覧なので、Electron の型に変換してよい。
    buildFromTemplate: (template) =>
      Menu.buildFromTemplate(template as readonly MenuItemConstructorOptions[] as MenuItemConstructorOptions[]),
    setApplicationMenu: (menu) => {
      Menu.setApplicationMenu(menu);
    },
  };
  installApplicationMenu(menuApi, process.platform);
}

// 2 つ目の起動なら、ウィンドウを作らずに終わる。
if (shouldBootApp) {
  void app.whenReady().then(() => {
    // 最初のウィンドウより先に、既定のメニューを外す。
    wireApplicationMenu();
    blockSpellCheckDownloads(session.defaultSession);
    wireIpc();
    createWindow();

    app.on('activate', () => {
      if (prefsQuitPhase === 'idle' && BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  }).catch(finishFailedStartup);
}

// `app.quit()` でも、各ウィンドウの close が来て、未保存の確認を通る。ここでは、終了によるものだと
// 控えるだけ。許されたら `app.quit()` を呼び直し、止めた終了を続ける。
//
// E2E だけは確認せずに通す。`electronApp.close()` は `app.quit()` を呼ぶので、未保存のまま終わる
// テストが止まってしまう。× ボタンの確認は `e2e/close-guard.spec.ts` が確かめる。
app.on('before-quit', () => {
  if (E2E_TEST) {
    closeGuardHub.forceAllow('E2E teardown (app.quit)');
    return;
  }
  closeGuardHub.noteQuitRequested();
});

// 全部のウィンドウが閉じた後で、受け取った設定の書き込みが終わるのを待つ。before-quit では、
// まだ未保存の確認が残っている。
app.on('will-quit', (event) => {
  if (prefsQuitPhase === 'released') return;
  if (prefsQuitPhase === 'waiting') {
    event.preventDefault();
    return;
  }
  const writer = appPrefsWriter;
  if (writer === undefined || !writer.hasPending()) return;
  event.preventDefault();
  prefsQuitPhase = 'waiting';
  const resumeQuit = (drained: boolean): void => {
    if (!drained) logCloseGuard(CLOSE_GUARD_LOG.prefsWaitTimedOut);
    // 完了または上限に達した後は再発行を一度だけ許し、終了待機をやり直さない。
    prefsQuitPhase = 'released';
    app.quit();
  };
  void writer.waitForIdle().then(resumeQuit, () => resumeQuit(false));
});

app.on('window-all-closed', () => {
  // ウィンドウは、確認で許可されない限り閉じない。ここで終了しても、確認は省かない。
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
