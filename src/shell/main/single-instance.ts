// 単一インスタンスロック（U3、後勝ち保存による編集内容消失の根治）。
//
// アプリを二重起動して同じ `.gimoza` を開くと、後の保存によって先の編集が消える。
// これが本アプリで既知の最後のデータ損失経路（単一インスタンスロックの欠如）だった。
// 利用者裁定（2026-07-25）により、v3（`time-map-app-3` の `src/main/index.ts` と
// `src/main/projectOpen.ts`）と同型で実装する。動作は次のとおりである。
//
// - 起動の最初期に `app.requestSingleInstanceLock()` を呼ぶ。
//   取得できなければ、ウィンドウを 1 枚も作る前に `app.quit()` を呼び、2 つ目のプロセスを静かに
//   終了する。
// - 取得できたら `second-instance` で既存ウィンドウを前面化する。
//   最小化されていれば `restore` してから `focus` を呼ぶ。
//   §7.4 非目標（OS のファイル関連付け起動なし）のため `argv` の `.gimoza` パス処理は不要であり、
//   v3 の `findProjectPathArg` と `sendProjectPathToWindow` の分岐は持ち込まず `focus` だけを行う。
//
// このモジュールは Electron を import しない純粋なロジックである（開発ガイド §5.41）。
// メインプロセスのロジックは Electron に依存させず、合成ルート（`index.ts`）だけが実物の `app` と
// `BrowserWindow` を接続する。共有 `userData` 環境（E2E/SMOKE）でロックをスキップするかどうかは、
// 合成ルートが `skipLock` で渡す。`userData` を共有する起動どうしがロックを取ると、
// 互いに終了させてしまうためである。詳細は `index.ts` の接続箇所の注釈を参照すること。

/**
 * Electron の `app` に対する最小のインターフェース（`requestSingleInstanceLock`、`quit`、
 * `second-instance` の登録のみ）。合成ルートだけが実物を渡し、テストはフェイクで実行する。
 */
export interface SingleInstanceApp {
  requestSingleInstanceLock(): boolean;
  quit(): void;
  on(event: 'second-instance', listener: () => void): void;
}

/**
 * 前面化に必要な `BrowserWindow` の構造的部分集合。v3 `projectOpen.ts` の `ProjectOpenWindow` に
 * 相当するが、`.gimoza` パス送出を除いた前面化専用の最小形である。
 */
export interface RevealableWindow {
  isMinimized(): boolean;
  restore(): void;
  focus(): void;
}

/**
 * 既存ウィンドウを前面化する（v3 の `revealProjectOpenWindow` と同型）。
 * 最小化されていれば `restore` してから `focus` を呼ぶ。
 * `focus` だけではタスクバーに最小化されたままになり前面に出ない。
 */
export function revealWindow(window: RevealableWindow): void {
  if (window.isMinimized()) {
    window.restore();
  }
  window.focus();
}

export interface AcquireSingleInstanceOptions {
  /** 実物（合成ルート）またはフェイク（テスト）の `app` インターフェース。 */
  readonly app: SingleInstanceApp;
  /**
   * `true` の場合はロックを一切取得しない（`requestSingleInstanceLock` を呼ばない）。
   * `userData` を共有して複数の Electron を起動する E2E/SMOKE 用の設定である。
   * ロックを有効にすると互いに終了させてしまうためスキップする。
   * 製品時の動作（`skipLock=false`）は変わらない。
   */
  readonly skipLock: boolean;
  /** 2 つ目の起動を検出したとき（`second-instance`）に実行する前面化処理。 */
  readonly onSecondInstance: () => void;
  /** 観測用ログの出力関数（コンソールなど）。任意。 */
  readonly log?: (message: string) => void;
}

/**
 * 単一インスタンスロックを取得する。共有 `userData` 環境ではスキップする。
 *
 * @returns このプロセスが起動を継続すべきなら `true`、他インスタンスが既にロックを保持していて
 * 中止する場合（既に `app.quit()` 済み）は `false`。呼び出し側は `false` のときウィンドウ生成や
 * `whenReady` の処理へ進んではならない。
 *
 * 不変条件: ロック未取得時の `app.quit()` はウィンドウ生成前に実行されるため、
 * FR-107 の終了確認ガードは一切関与しない。このガードは `createWindow` でウィンドウに設定される。
 */
export function acquireSingleInstanceLock(options: AcquireSingleInstanceOptions): boolean {
  const { app, skipLock, onSecondInstance, log } = options;

  if (skipLock) {
    log?.('[single-instance] lock skipped (shared userData: E2E/SMOKE)');
    return true;
  }

  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    // 2 つ目のプロセスは静かに終了する。ウィンドウ生成前のため、終了確認ガードは関与しない。
    log?.('[single-instance] another instance holds the lock; quitting this one');
    app.quit();
    return false;
  }

  // 1 つ目のプロセスでは、以後の二重起動を前面化処理に切り替える。
  app.on('second-instance', onSecondInstance);
  return true;
}
