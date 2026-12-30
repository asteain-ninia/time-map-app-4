import { mkdirSync } from 'node:fs';
import { copyFile, readdir, readFile, rm, stat } from 'node:fs/promises';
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

// Electron のメインプロセス。shell 層は domain のみを import でき、ui と render は import しない。

// 開発と検査のための環境変数。配布版では 1 つも読まない（dev-env.ts）。
const DEV_ENV = readDevEnv(process.env, app.isPackaged);

// スモークテストモード（SMOKE_TEST=1）では、whenReady → createWindow → サンドボックス下での
// プリロード読み込み → レンダラーの読み込み完了までを実行し、成否を機械的に判定して決まった終了
// コードで終了する。これにより、GUI を目視確認せずに、受け入れ基準 1（空ウィンドウの起動）と 5
// （ウィンドウを描画するセキュリティ設定）を検証できる。
const SMOKE_TEST = DEV_ENV.smokeTest;
const SMOKE_TIMEOUT_MS = 30_000;

// E2E モード（E2E_TEST=1）では、Playwright for Electron が実際の合成ルートをヘッドレスで操作する。
// SMOKE_TEST と同様にディスプレイ不要のオフスクリーン描画を行うが、SMOKE_TEST と異なり
// did-finish-load 時に自動終了しない。テストがレンダラーを操作できるよう、アプリを
// 起動したままにする（U43 / 技術方針 2.14）。sandbox、contextIsolation、nodeIntegration の
// セキュリティフラグは一切緩和しない。
const E2E_TEST = DEV_ENV.e2eTest;

// オフスクリーン専用モード（E2E_OFFSCREEN=1）は、オフスクリーン描画だけを有効にし、
// E2E 専用の投入口（`window.timeMapE2E` / `window.__E2E__`）は本番と同じく開かない第 3 の
// フラグである（F1）。
//
// 必要な理由: 本番相当の起動では E2E 用の口が公開されないことを実物で確かめる spec
// （e2e/production-harness-absent.spec.ts）は、E2E_TEST を外して起動するしかない。
// しかしオフスクリーン描画は E2E_TEST または SMOKE_TEST のときだけ有効になるため、
// その spec だけが実ウィンドウを開いてしまう。実ウィンドウの起動には画面のある環境が必要であり、
// ヘッドレス実行には適さない。フラグを「公開を有効にする」と「オフスクリーンで描画する」の 2 つに
// 分ければ、本番と同じ条件のままヘッドレスで公開の有無を検査できる。
// このフラグは additionalArguments に何も追加しないため、プリロードもレンダラーも何も公開せず、
// 検査対象の性質は変わらない。
const E2E_OFFSCREEN = DEV_ENV.e2eOffscreen;

// 3 つのフラグをまとめた起動モードである。オフスクリーンで描画するか（webPreferences）と
// ウィンドウを表示するか（ready-to-show）は同じ条件で決まる。
// そのため、判定処理は Electron に依存しない ./headless-window に置いて単体テスト済みとし、
// ここではそれを参照するだけにする（開発ガイド §5.41）。
const HEADLESS_FLAGS: HeadlessFlags = {
  e2eTest: E2E_TEST,
  smokeTest: SMOKE_TEST,
  e2eOffscreen: E2E_OFFSCREEN,
};

// E2E 専用の回避経路（F2）である。「名前を付けて保存」の保存先を、ネイティブの保存ダイアログを
// 出さずに環境変数で指定する。Playwright は OS のダイアログを操作できないため、
// これが無いと実データを使わずに保存成功の経路（V12 ③「最終保存時刻が見える」）を通せない。
// 従来は実データを開く spec でしか確認できていなかった。
// 本番ではフラグ自体が存在しないため、E2E_TEST=1 のときだけ読み込み、本番の挙動は変えない。
const E2E_SAVE_AS_PATH = DEV_ENV.e2eSaveAsPath;

// E2E 専用の回避経路（増分 8D の手直し）である。「開く」ダイアログ（ファイル →「開く」と、
// 世代の一覧の「元のファイルを選ぶ」）で返すパスを環境変数で指定する。
// E2E_SAVE_AS_PATH と同じく E2E_TEST=1 のときだけ読み込む。本番ではフラグ自体が存在しない。
const E2E_OPEN_PATH = DEV_ENV.e2eOpenPath;

// --- 表示名を gimoza に固定する（現状.md B3 / FR-115） ----------------------
//
// アプリの正式名称は gimoza である。`time-map-app-4`（package.json の `name`）は開発時の
// コードネームであり、利用者の目に触れてはならない。Electron の `app.getName()` は既定値としてその
// `name` を使うため、そのままにするとレンダラーの `alert()` / `confirm()` が出すネイティブダイア
// ログのタイトルにコードネームが表示される（実機報告「ファイル読み込み失敗のタイトルが
// time-map-app-4」）。darwin のアプリメニュー（`{ role: 'appMenu' }` の「gimoza について」「gimoza
// を終了」）にも同様に表示される。そのため、ready より前、かつ userData を使う最初の処理（下の単一
// インスタンスロック）より前に名前を差し替える。
//
// userData の実パスは従来のまま据え置く。`app.getName()` を変えると `app.getPath('userData')` の
// 既定値も `%APPDATA%/time-map-app-4` から `%APPDATA%/gimoza` へ移り、FR-117 の診断ログ
// （userData/logs）や Electron 自身のキャッシュの置き場が変わってしまい、利用者には設定が
// 消えたように見える。名前変更は表示だけの問題であるため、データを移行する理由はない。
// そこで、改名前に解決済みの userData パスを取得し、改名後に同じ値へ設定し直す。
//
// `%APPDATA%/time-map-app-4` を固定文字列で書かないのは、E2E やスモークテストが `--user-data-dir`
// で隔離した userData を渡すためである（e2e/helpers.ts・scripts/smoke-launch.mjs）。
// 取得した値をそのまま書き戻せば、その隔離も壊さない。なお `app.setPath` は存在しないディレクトリを
// 渡すと例外を送出する（Electron 公式ドキュメント）ため、初回起動に備えて先にディレクトリを
// 作成する。
//
// package.json に `productName: "gimoza"` を追加する方法もあるが、その場合は起動時点で既に userData
// の既定値が `%APPDATA%/gimoza` になってしまい、旧パスを固定文字列で書き戻す必要が出て E2E の隔離を
// 壊す。名前の差し替えはここ 1 箇所に限定する。
const APP_DISPLAY_NAME = 'gimoza';
const resolvedUserDataPath = app.getPath('userData');
mkdirSync(resolvedUserDataPath, { recursive: true });
app.setPath('userData', resolvedUserDataPath);
app.setName(APP_DISPLAY_NAME);

disableProxyLookup(app.commandLine);

// --- ユニット U3: 単一インスタンスロック（lost-update 根治 / v3 同型） ------
//
// 二重起動して同じ .gimoza を開くと、後勝ちの保存によって先の編集が消える。
// これは本アプリに残る最後の既知データ損失経路である。そのため起動最初期（whenReady や createWindow
// より前）にロックを取得し、取得できなければ即座に終了する。
// 判定ロジックは Electron に依存しない ./single-instance に置いて単体テスト済みとし、
// ここでは実物の app と BrowserWindow の束縛だけを行う（開発ガイド §5.41 合成ルート）。
//
// 共有 userData に関する制約: Playwright の `_electron.launch` はアプリ起動時に `--user-data-dir`
// を渡さない（playwright-core .../electron/loader.js の実測では chromium スイッチのみ追加される）。
// 何もしなければ、E2E や SMOKE で起動した複数の Electron は既定の userData を共有する。
// e2e/helpers.ts と scripts/smoke-launch.mjs は隔離した userData を渡すが、
// E2E では同じワーカーの起動どうしが 1 つを共有する。requestSingleInstanceLock は userData パス
// 単位のロックであるため、同じ userData を使う起動がロックを取得すると互いのロックを奪い合い、
// E2E 全体が失敗する。そのため E2E や SMOKE では skipLock=true としてロックを一切取得しない。
// 製品の挙動は変わらない。ロックの挙動自体は single-instance.test.ts の app モックで状態機械
// レベルまで検証している。
//
// 不変条件（FR-107 close ガードとの非干渉）: ロック取得失敗時の app.quit() はウィンドウ生成前に
// 実行されるため、createWindow でウィンドウに設定する close ガードは関与しない。
// E2E のときだけ、テスト実行プロセスが強制終了された場合に自身も終了する（非表示のウィンドウが
// 残るのを防ぐ。B122）。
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

const shouldBootApp = acquireSingleInstanceLock({
  app,
  skipLock: E2E_TEST || SMOKE_TEST || E2E_OFFSCREEN,
  // 2 つ目の起動を検知したら、1 つ目の（唯一の）ウィンドウを前面に出す。
  // v3 と同様に、最小化されていれば復元してからフォーカスする。
  // §7.4 の非目標により、argv の .gimoza パス処理は行わずフォーカスのみを行う。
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
  // 起動経路を機械的に検証する。具体的には、createWindow が成功し、サンドボックス下でプリロードが
  // エラーなく読み込まれ、レンダラーが `did-finish-load` に到達したことを確認する。
  // `ready-to-show` は意図的に待たない。そのイベントは実際のコンポジタやディスプレイに依存するため
  // ヘッドレス（オフスクリーン）実行では発火しないが、`did-finish-load` であれば AC1/AC5 の確認に
  // 必要なプリロードとレンダラーの読み込み経路全体を通過する。
  const timer = setTimeout(() => {
    smokeFail(`timed out after ${String(SMOKE_TIMEOUT_MS)}ms before did-finish-load`);
  }, SMOKE_TIMEOUT_MS);

  // これらのイベントはいずれも起動経路の破損（プリロード・サンドボックス・読み込みの失敗）を示す。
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

// --- FR-107 close ブリッジ (終了確認ガードの起動経路) -----------------------
//
// 「× / Alt+F4 / タスクバー / OS シャットダウンで未保存確認が出ない」という残存 HIGH 問題の根治
// 点である。判断ロジックは Electron に依存しない ./close-guard に置いて単体テスト済みとし、
// ここでは実物の BrowserWindow / webContents / app / タイマー / ログの束縛だけを行う
// （開発ガイド §5.41 合成ルート）。`ipcMain.handle` はチャネルごとに 1 回しか登録できないため、
// ハブはモジュール内に 1 つだけ置く。応答の受け口は wireIpc の 1 箇所に集約し、
// 要求 ID でウィンドウごとのガードへ振り分ける。これによりウィンドウを再作成しても多重登録は
// 起きない。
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

/**
 * close ガードの診断ログを 1 行出力する。コンソール（開発時や E2E で観測可能）と FR-117 のローカル
 * 診断ログの両方に記録する。ファイル出力は失敗を許容する。
 * 起動前や書き込み失敗時でも終了判断には影響させず、ログの失敗によってウィンドウが閉じられなくなる
 * 事態を防ぐ。
 */
function logCloseGuard(message: string): void {
  console.warn(message);
  writeMainDiagnostic({
    level: 'warning',
    message,
    recordedAtMs: Date.now(),
    context: { summary: 'close-guard' },
  });
}

/** メインプロセス側の記録を診断ログへ書く（FR-117）。書けなくても、ほかの動きに影響させない。 */
function writeMainDiagnostic(record: DiagnosticLogRecord): void {
  const env = diagnosticLogEnv;
  if (env === undefined) return;
  void appendDiagnosticLog(env, record).catch(() => undefined);
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    // FR-114: ドメイン層の共有定数による最小サイズ 800×600。
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    // HB3-24: OS ネイティブのメニューバーを隠す。アプリ独自のメニューバーを主に使うためである。なお
    // win32 と linux では `wireApplicationMenu` がアプリケーションメニューを完全に削除するため、Alt
    // キーで表示される対象が無く、このフラグは実質何もしない念のための設定となる。一方 darwin では
    // 最小メニューが残るため引き続き有効であり、今後メニューを再導入した場合にもネイティブのバーが
    // 一瞬表示されるのを防ぐ。
    autoHideMenuBar: true,
    show: false,
    // Electron 45 は、枠を持たない画面外描画のウィンドウを、画面の倍率が 1.25 のとき 2px 大きく作る。
    // 枠の種類をこの値にすると、頼んだ大きさになる（実測）。本番のウィンドウには影響しない。
    ...(isHeadlessRun(HEADLESS_FLAGS) ? { thickFrame: false } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      // レンダラーのセキュリティ設定。コンテキスト分離、Node 統合の無効化、完全なサンドボックスを
      // 有効にする。
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // スモークテストと E2E モードではオフスクリーンで描画し、ディスプレイやコンポジタ無しで起動と
      // 操作の経路を検証できるようにする。sandbox、contextIsolation、nodeIntegration のセキュリティ
      // フラグは上記のまま緩和しない。
      // 倍率は画面の設定に合わせる。Electron 42 から、指定しないと 1 倍に固定され、
      // `--force-device-scale-factor` で倍率を変える検査も効かなくなる。
      ...(isHeadlessRun(HEADLESS_FLAGS)
        ? { offscreen: { deviceScaleFactor: screen.getPrimaryDisplay().scaleFactor } }
        : {}),
      // E2E 専用のフラグ（src/shell/ipc/e2e-harness.ts）。E2E_TEST=1 のときだけプリロードの
      // process.argv にフラグを追加し、プリロードはそれを参照して E2E ブリッジ（timeMapE2E）を
      // 公開する。本番では空配列となり、何も追加せず何も公開しない。フラグの内容は両側のテストで
      // 固定済みである。
      additionalArguments: [...e2eHarnessAdditionalArguments(E2E_TEST)],
    },
  });

  if (SMOKE_TEST) {
    attachSmokeProbes(window);
  }

  // FR-107: 未保存確認を通さずにウィンドウを閉じさせない。close イベントは既定で preventDefault
  // し、レンダラーのガードが許可したときだけ 1 回限りで再び close する（close-guard.ts）。
  // リスナーはこの window インスタンスに限定されるため、activate によるウィンドウ再作成や開発時の
  // リロードで多重登録されない。'closed' イベントで dispose し、保留状態とタイマーを破棄する。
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
    // レンダラーが破棄済みかクラッシュ済みかだけを確認する。購読側が動作して照会に応答できるかは、
    // ここでは判定せず即時 ACK で確認する。close-guard.ts の ADR にある通り、旧来の rendererLoaded
    // という片方向ラッチは、中断されたナビゲーションで恒久的に false となって確認なしで閉じる問題
    // （fail-open）と、did-finish-load 後の購読者不在で閉じられなくなる問題（fail-closed の停止）を
    // 引き起こした。そのためここは、破棄済みまたはクラッシュ済みなら照会しても無駄なため、即座に
    // 許可する用途に限定する。
    rendererReachable: () =>
      !window.isDestroyed() &&
      !window.webContents.isDestroyed() &&
      !window.webContents.isCrashed(),
    // 所見3 event.sender の検証。このウィンドウの webContents.id を返す。ハブは要求を送った先の id
    // を記録し、この id から来た ACK と判定だけを受理する。別の webContents から偽装された応答は
    // 無視する。
    senderId: () => window.webContents.id,
    // 所見1 HIGH: ACK タイムアウト（レンダラーのフリーズや購読者不在で ACK が返らない状態）のとき、
    // レンダラー不要のネイティブ確認ダイアログを表示する。
    // 既定の選択は [キャンセル]（閉じない）である。旧実装ではここで黙って閉じていたため、
    // 巨大な checkConsistency 等でフリーズした未保存のレンダラーがデータ損失を起こし、
    // fail-closed の契約に違反していた。利用者が「終了する」を明示的に選んだときだけ閉じる。
    //
    // E2E と SMOKE ではモーダルダイアログを Playwright や自動終了から操作できず、
    // 全 spec の終了処理がタイムアウトまで停止する。そのため、この環境では即座に true を返す
    // （従来の allowWithoutRenderer 相当で、ACK が無ければ閉じる）。
    // × ボタン経路の close ブリッジ本体は e2e/close-guard.spec.ts で実測できる。
    // 生きたレンダラーでは発火しない ACK タイムアウト経路は、close-guard.test.ts の単体テストで状態
    // 機械レベルまで検証している。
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
      // response は buttons 配列のインデックスである（0=キャンセル、1=終了する）。
      return response === 1;
    },
  });
  window.on('close', (event) => {
    if (closeGuard.onCloseAttempt() === CLOSE_DECISION.Block) {
      event.preventDefault();
    }
  });
  // 照会中にナビゲーションや再読み込みでドキュメントの破棄が始まった場合、その照会の応答は
  // 届かない。ガードは照会を中止して idle に戻し、自動では閉じない。これによりナビゲーション
  // 中断時に確認なしで閉じる問題（fail-open）を防ぐ（所見1 の核心）。照会中でなければ何もしない。
  window.webContents.on('did-start-loading', () => {
    closeGuard.noteRendererReloading();
  });
  // 照会中にレンダラーがクラッシュした場合、未保存データはプロセスごと失われているため、
  // 確認を省略して閉じる。これによりダイアログを出したままウィンドウが固まるのを防ぐ。
  // 照会中でなければ何もしない（通常操作中のクラッシュで勝手に閉じないため）。
  // 停止の理由は診断ログに残す（FR-117）。
  window.webContents.on('render-process-gone', (_event, details) => {
    const record = rendererGoneRecord(details, Date.now());
    if (record !== undefined) writeMainDiagnostic(record);
    closeGuard.noteRendererGone();
  });
  window.on('closed', () => {
    closeGuard.dispose();
  });

  // ウィンドウを画面に表示するのは本番だけとする（headless-window.ts）。
  // E2E とスモークテストはオフスクリーン描画のため表示が不要である。
  // 表示すると OS のフォーカスを奪うため、6 ワーカーで Electron が次々起動する E2E の 2 分間、
  // 利用者が PC で他の作業をできなくなる（実測と再現条件は開発ガイド §5.66）。
  // `show: false` のままにすれば前面には出ない。
  if (windowRevealAction(HEADLESS_FLAGS) === 'show') {
    window.on('ready-to-show', () => {
      window.show();
    });
  }

  // オフライン専用であり、開発時のみ開発サーバーを読み込み、それ以外はバンドル済みの HTML を読み
  // 込む。外部 URL は一切読み込まない。Codex MED「dev URL」: 環境変数で指定された開発用 URL は、
  // ループバックの http オリジンの場合だけ受け入れる（renderer-entry.ts）。不正な
  // ELECTRON_RENDERER_URL が、プリロードを有効にしたウィンドウをリモートオリジンに
  // 向けないようにするためである。信頼できない値はバンドル済みのファイル読み込みに切り替える。
  const devServerUrl = isTrustedDevServerUrl(DEV_ENV.rendererUrl) ? DEV_ENV.rendererUrl : undefined;

  // ナビゲーションの制限（同じ MED）。新規ウィンドウのオープンは常に拒否し、
  // ページ内ナビゲーションは開発サーバー自身のオリジン（HMR のフルリロード用）のみ許可する。
  // 本番ではすべての will-navigate を拒否する。このアプリは正規のページ遷移を行わないためであり、
  // ドロップ領域外への誤ったファイルドロップでドキュメントが置き換わるのを防ぐ。
  // 型付きのドロップ経路はナビゲーションではなく LoadDropped を通る。
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigation(url, devServerUrl)) {
      event.preventDefault();
    }
  });

  // U15 送信元許可リスト（Codex MED）。このウィンドウの webContents を invoke ハンドラーの
  // 信頼された IPC 送信元として登録し、close 時に削除する。
  // DevTools や他の webContents はこの集合に入らない。'closed' ハンドラー内では既に webContents が
  // 破棄されているため、id はこの時点で取得しておく。
  const senderId = window.webContents.id;
  trustedSenderIds.add(senderId);
  window.on('closed', () => {
    trustedSenderIds.delete(senderId);
  });

  // 既定メニューの撤去で toggleDevTools ロールが消えたため、開発時のみ DevTools を開く操作を戻す。
  // 製品ビルド（loadFile 経路）では有効にならないため、制限は保たれる。
  // 判定は app-menu.ts の純粋関数で行う。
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

// --- 型付き IPC の配線 (U15) ------------------------------------------------
//
// 共有契約のハンドラーを実際の Electron 側の協力オブジェクトに結び付ける。
// 対象は、ダイアログ、ファイルシステム読み込み、原子保存用の fs ポート（node:fs）、
// バックアップ用の fs ポート、実時計と一意のトークン、および自動保存スケジューラである。
// 受け取り側のロジックは Electron に依存しない ./ipc-handlers に置いて単体テスト済みとし、
// ここでは実行時の束縛だけを行う（開発ガイド §5.41）。
let currentDocumentPath: string | undefined;

/**
 * U15 送信元許可リスト（Codex MED）。自アプリのウィンドウに属する webContents の id の集合である。
 * invoke ハンドラーは、この集合に含まれる送信元からの要求だけを受け付け、DevTools や想定外の挿入
 * フレームなど他の webContents からの要求は無効として拒否する。createWindow が作成時に id を
 * 追加し、'closed' 時に削除する。参照時にはその時点の集合を使う。
 */
const trustedSenderIds = new Set<number>();

/**
 * UC1 round-2: 読み込み先の一時的な保留場所（1 件分）。読み込みに成功すると、
 * {@link currentDocumentPath} を直接更新する代わりに `{ token, path, senderId }` をここへ保留する。
 * レンダラーが読み込みの確定時点でトークンを確定すると、保留中のパスが {@link currentDocumentPath}
 * に反映される。修復の中断などで確定されなかった場合、次の読み込みで
 * 上書きされるまでここにとどまり、{@link currentDocumentPath} を読む Save 処理から
 * 参照されることはない。
 */
let pendingLoadPathEntry: PendingLoadEntry | undefined;

/**
 * MED (save/load レース): 読み込み確定で保存先が切り替わるたびに増える単調増加カウンタである。
 * 保存処理は開始時にこの値を記録し、書き込み中に値が増えていた場合は自身の `currentPath` を
 * 更新しない。これにより、古い保存処理が、並行する読み込みで更新されたばかりの保存先を巻き戻すのを
 * 防ぐ。
 */
let loadCommitCount = 0;

/**
 * 増分 8D: 世代の一覧でレンダラーへ渡した id の対応表（`ListBackups` のたびに全体を差し替える）と、
 * 世代から復元した元のファイルのパス。後者は、保存先が未確定に戻った後の一覧対象および「名前を
 * 付けて保存」の既定値として使う。
 */
let issuedBackups: ReadonlyMap<string, IssuedBackup> = new Map();
let restoredSourcePath: string | undefined;
/**
 * 増分 8D の手直し: 世代の一覧の基準候補（開こうとして未確定のファイル、および一覧パネルで選んだ
 * 元のファイル）と、世代の地物数のキャッシュ。キャッシュのキーはパス・サイズ・更新時刻である。
 */
let backupSourceCandidate: string | undefined;
const backupFeatureMemo = new Map<string, number | null>();

/**
 * FR-117 診断ログの環境。`wireIpc` が起動時（`app.getPath` を使うため app ready 後）に一度だけ
 * 設定する。close ガードのログ（{@link logCloseGuard}）も同じ 1 つの環境を読む。
 * これはログ出力先が 2 つに割れないようにする単一の真実源である。
 * 設定前は `undefined` であり、ファイル出力を行わない。
 */
let diagnosticLogEnv: DiagnosticLogEnv | undefined;
// IPCの設定書き込みの唯一の列。ウィンドウが消えた後も、実際のアプリ終了まで主が保持する。
let appPrefsWriter: SerialAppPrefsWriter | undefined;
let prefsQuitPhase: 'idle' | 'waiting' | 'released' = 'idle';

function buildSaveEnv(): SaveEnv {
  return {
    deflate: deflateInThreadPool,
    atomicFs: nodeFsOps,
    backupFs: {
      // 非同期（node:fs/promises）で実装し、バックアップの一覧取得・コピー・削除がメインプロセスの
      // イベントループをブロックしないようにする（bughunt4）。
      listDir: (dir) => readdir(dir),
      copyFile: async (sourcePath, destPath) => {
        await copyFile(sourcePath, destPath);
      },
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

/**
 * 診断ログの永続化環境（FR-117 / FR-02）。ファイルは `userData/logs` 以下に保存し、
 * 日次でローテーションして既定の世代数を超えた古いものを削除する。
 * fs 操作は本番用の `node:fs/promises` を結び付け、ファイル名生成・世代選択・追記のロジックは
 * Electron に依存しない形で単体テスト済みとする（開発ガイド §5.41）。
 */
function buildDiagnosticLogEnv(): DiagnosticLogEnv {
  return {
    fs: nodeDiagnosticLogFs,
    dir: join(app.getPath('userData'), 'logs'),
    now: () => new Date(),
    keepGenerations: DEFAULT_DIAGNOSTIC_LOG_GENERATIONS,
  };
}

function wireIpc(): void {
  const currentPath: CurrentPathRef = {
    get: () => currentDocumentPath,
    set: (path) => {
      currentDocumentPath = path;
    },
  };

  // UC1 round-2: 保留中の読み込み先の保持オブジェクトと、読み込みごとのトークン生成元。実際の
  // `randomUUID` を使うことで確定トークンを推測不能にし、LoadResponse.commitToken を受け取った
  // レンダラーだけが保存先を更新できるようにする。
  const pendingLoadPath: PendingLoadPathRef = {
    get: () => pendingLoadPathEntry,
    set: (entry) => {
      pendingLoadPathEntry = entry;
    },
  };

  // MED (save/load レース): 読み込み確定の世代カウンタ。runSave（開始時に値を取得）と
  // handleCommitLoadedPath（破壊的な読み込み確定時に増加）が共有する。
  const loadCommitCounter: LoadCommitCounterRef = {
    get: () => loadCommitCount,
    bump: () => {
      loadCommitCount += 1;
    },
  };

  // FR-117 の根本修正（教訓 5.7 合成ルートの結線漏れ）。レンダラーの DiagnosticLogger の出力先は
  // AppendLog を呼び出す。ここでローカルファイルのアダプターに結び付け、利用者が実機で見た警告が
  // 実際にディスクへ永続化されるようにする。以前は出力先が未設定だったため、
  // ファイルシステムに何も出力されていなかった。古い世代のログは起動時に一度だけ削除する
  // （失敗しても起動は止めない）。close ガードのロガーも同じ環境を読むよう、
  // モジュールレベルの単一の真実源を設定する。
  diagnosticLogEnv = buildDiagnosticLogEnv();
  // 決定 (2): アプリ側の設定ファイルの置き場（userData 直下の 1 ファイル）。
  const appPrefsEnv: AppPrefsEnv = { fs: nodeAppPrefsFs, userDataDir: app.getPath('userData') };
  // 書き込みは 1 件ずつ順番に行う。読み込み・マージ・書き込みを同時に実行すると、
  // 先の更新が消えるためである（1-3）。
  const writeAppPrefsInOrder = serialAppPrefsWriter(appPrefsEnv);
  appPrefsWriter = writeAppPrefsInOrder;
  const logEnv = diagnosticLogEnv;
  installProcessErrorLog(process, writeMainDiagnostic, Date.now);
  // 画面を出さない実行（E2E）では、知らせのウィンドウも出さず、標準エラー出力に書く。
  if (isHeadlessRun(HEADLESS_FLAGS)) {
    process.on('uncaughtException', (error) => console.error(error));
  } else {
    installUncaughtExceptionNotice(process, (title, message) => dialog.showErrorBox(title, message));
  }
  void pruneDiagnosticLogs(logEnv);

  // 自動保存スケジューラは、同じ型付きチャネルを通じてレンダラーに保存を実行させる（実行中の
  // manifest とアセットのバイト列をレンダラーが保持しているため）。間隔は設定から読み込む（既定 5
  // 分）。コードに置くのは既定値だけとする。
  const scheduler = createAutoSaveScheduler(() => {
    const target = BrowserWindow.getAllWindows()[0];
    if (target !== undefined) {
      // チャネル名はハードコードせず、1 か所で定義した契約から参照する。プリロードの購読側
      // （onAutoSaveTick）も同じ定数を使う。
      target.webContents.send(IPC_CHANNEL.AutoSaveTick);
    }
  });
  let autoSaveIntervalMs = DEFAULT_AUTO_SAVE_INTERVAL_MS;
  scheduler.reconfigure(autoSaveIntervalMs);

  // 設定ファイルを読めるまでは undefined のままにし、保存で古い世代を消さない（B963）。
  let maxGenerations: number | undefined;

  const applyAutoSaveConfig = (config: AutoSaveConfig): void => {
    autoSaveIntervalMs = config.intervalMs;
    scheduler.reconfigure(config.intervalMs);
    maxGenerations = config.maxGenerations;
  };

  // E2E_TEST=1 のときだけ、本体のモジュール変数を参照する関数をメインプロセス内に設ける（起動の使い
  // 回しの監視。e2e/shared-launch.ts）。プリロードにもレンダラーにも公開しない。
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
      // The contract handler is typed structurally (...never[]); Electron's
      // ipcMain.handle wants (event, ...any[]). They are call-compatible at
      // runtime; bridge the variance here at the single wiring point.
      ipcMain.handle(channel, handler as Parameters<typeof ipcMain.handle>[1]);
    },
    // 親ウィンドウを渡して OS のモーダルダイアログにする（B120）。判定は ./native-dialogs に置き、
    // ここでは実際の実装を結び付けるだけにする。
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
      // FR-04 読み込み前のサイズ上限チェック。ファイルを読まずにサイズを取得する。
      // handleOpenImage が選択されたベースマップ画像のサイズを調べ、64 MB の上限を超える場合は
      // 読み込み前に拒否する。
      statSize: (path) => stat(path).then((s) => s.size),
      // 増分 8D の手直し: 世代の地物数キャッシュのキー（パス・サイズ・更新時刻）。
      statInfo: (path) => stat(path).then((s) => ({ size: s.size, mtimeMs: s.mtimeMs })),
    },
    saveEnv: buildSaveEnv(),
    currentPath,
    pendingLoadPath,
    newLoadToken: () => randomUUID(),
    loadCommitCounter,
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
    backupFeatureMemo,
    applyAutoSaveConfig,
    get maxGenerations(): number | undefined {
      return maxGenerations;
    },
    appendDiagnosticLog: (record) => appendDiagnosticLog(logEnv, record),
    // 決定 (2): アプリ側の設定（userData の JSON 1 ファイル）。
    // プロジェクトとは別の置き場であり、「初回ガイドを今後出さない」のような、
    // この PC 固有の記録だけを保持する。
    readAppPrefs: () => readAppPrefs(appPrefsEnv),
    writeAppPrefs: writeAppPrefsInOrder,
    // FR-107 close ブリッジ: レンダラーの終了確認の判定をガードのハブへ渡す。
    // `ipcMain.handle` の多重登録を防ぐため、受け口はここ 1 箇所だけとする。
    // payload の検証はハブ側で行う。
    acceptCloseVerdict: (payload, senderId) => {
      closeGuardHub.acceptVerdict(payload, senderId);
    },
    // FR-107 の close ブリッジ。購読者不在を検出するため、レンダラーからの受領 ACK を同じハブへ
    // 渡す。要求元ウィンドウからの応答かどうかを検証するため、senderId（event.sender.id）も渡す
    // （所見3）。
    acceptCloseAck: (payload, senderId) => {
      closeGuardHub.acceptAck(payload, senderId);
    },
    // U15 の送信元許可リスト（Codex MED）。invoke ハンドラーを呼び出せるのは、
    // このアプリのウィンドウの webContents だけに制限する。
    // 有効な送信元の集合は createWindow が管理する。
    isTrustedSender: (senderId) => trustedSenderIds.has(senderId),
  };

  registerIpcHandlers(deps);
  // 増分 8D。設定画面で変更した自動保存の間隔と世代数を、起動のたびに再適用する。
  // 設定は userData の app-prefs.json から読み込む。ほかのアプリが使っていて読めない場合は、5 分
  // 間隔で動かし、次の保存で読み直す。
  void restoreAutoSaveConfig(deps);
}

/**
 * 純粋な {@link installApplicationMenu} の決定を、Electron の実際の `Menu` に結び付ける。
 * 開発ガイド §5.41 の方針に従い、構成のルートで実行時の依存オブジェクトを供給する。
 * この処理は最初のウィンドウを作る前に必ず実行する。Electron の既定のアプリケーションメニューが
 * 有効な間は、以下のキー入力がメニュー側で先に処理され、レンダラーに keydown イベントが届かない
 * （実測で Ctrl+0 がアプリに届かなかったため D58 となった）。
 *
 * - Ctrl+R / Ctrl+Shift+R: 再読み込み。編集中のプロジェクトが失われる。
 * - Ctrl+W: ウィンドウを閉じる。
 * - Ctrl+0 / Ctrl+±: ページの拡大・縮小。FR-16 の座標対応が崩れる。
 * - Ctrl+Shift+I
 *
 * 適用範囲: この処理が塞ぐのは Ctrl+W という一経路だけである。
 * × ボタン、Alt+F4、タスクバー、OS シャットダウン時の未保存確認は、FR-107 の close ブリッジが
 * 担当する。具体的には、`createWindow` の `window.on('close')` から `closeGuardHub` を経てレン
 * ダラーの 3 択ガードを開き、許可された場合のみ 1 回限りの再 close を行う。
 * メニューの削除はキー入力の割り当て、close ブリッジはウィンドウ終了の制御であり、
 * 両者は独立している。どちらが欠けても別の経路で確認が抜ける。
 */
function wireApplicationMenu(): void {
  const menuApi: ApplicationMenuApi<Menu> = {
    // The template is role-only, so it is structurally a subset of Electron's
    // MenuItemConstructorOptions; the cast is confined to this single binding point.
    buildFromTemplate: (template) =>
      Menu.buildFromTemplate(template as readonly MenuItemConstructorOptions[] as MenuItemConstructorOptions[]),
    setApplicationMenu: (menu) => {
      Menu.setApplicationMenu(menu);
    },
  };
  installApplicationMenu(menuApi, process.platform);
}

// U3: ロックを取得できなかった 2 つ目のプロセスは、whenReady を待たずにウィンドウを作らないまま
// 終了する。ここを通るのは、`shouldBootApp === true` の場合だけである。
// つまり 1 つ目のプロセスか、共有 userData によってロックを省略した E2E/SMOKE のプロセスに
// 限られる。
if (shouldBootApp) {
  app.whenReady().then(() => {
    // 最初のウィンドウを作る前に実行し、既定のメニューが有効にならないようにする（データ損失の根本
    // 修正）。
    wireApplicationMenu();
    blockSpellCheckDownloads(session.defaultSession);
    wireIpc();
    createWindow();

    app.on('activate', () => {
      if (prefsQuitPhase === 'idle' && BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  }, (error: unknown) => {
    if (SMOKE_TEST) {
      smokeFail(`whenReady rejected: ${String(error)}`);
      return;
    }
    app.quit();
  });
}

// FR-107 の close ブリッジとアプリ終了経路の整合。
//
// `app.quit()`（darwin の Cmd+Q や明示的な終了）は、before-quit の後に各ウィンドウの close
// イベントを発火する。その close も上記のガードを通るため、終了経路からでも未保存確認は
// 迂回されない。ここでは、この close が quit 由来であることをハブに記録するだけにとどめる。
// 許可されたとき、ガードは `window.close()` ではなく `app.quit()` を再発行する。
// これにより、close を preventDefault して中断された終了処理がそのまま再開する。
// darwin で window-all-closed が終了を呼び出さない差異もこれで吸収できる。
// 拒否された場合、フラグはハブ側で解除される。
//
// E2E テスト基盤のための例外処理（製品の挙動は変わらない）: Playwright の `electronApp.close()` は
// メインプロセスで `app.quit()` を評価し、プロセス終了を待つ。
// 未保存状態で終わる既存 spec の teardown がガードに止められると、全 spec がタイムアウトまで
// 停止してしまう。そのため E2E_TEST のときだけ、quit 由来の close を確認なしで許可する。
// × ボタンや Alt+F4 に相当する `window.close()` は許可しないため、close ブリッジ本体は
// e2e/close-guard.spec.ts で検証できる。
app.on('before-quit', () => {
  if (E2E_TEST) {
    closeGuardHub.forceAllow('E2E teardown (app.quit)');
    return;
  }
  closeGuardHub.noteQuitRequested();
});

// before-quit ではまだ未保存確認が残っている。その順序は変えず、すべてのウィンドウの close が
// 許可された後の will-quit で、メインプロセスが受け取った設定書き込みだけを待つ。E2E の終了許可や
// 到達不能のレンダラーでも、受領済みの書き込みは同じ扱いにする。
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
  // ここへ到達するのは close ガードが許可した後だけである。
  // 拒否された場合や無応答の場合は、ウィンドウは閉じずに開いたままである。
  // そのため、ここで無条件に終了しても未保存確認は迂回されない。
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
