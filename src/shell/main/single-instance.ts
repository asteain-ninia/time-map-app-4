// アプリを 1 つだけ起動する。2 つで同じ `.gimoza` を開くと、後の保存が先の編集を消す。
//
// - 起動の最初に `app.requestSingleInstanceLock()` を呼び、取れなければ、ウィンドウを作る前に
//   終わる。
// - 取れたら、2 つ目が起動されたときに、今のウィンドウを前に出す。渡されたファイルは開かない。
//
// E2E とスモークテストでは `skipLock` でロックを取らない。同じ `userData` を使う起動どうしが、
// 互いに終わらせてしまう。

/** Electron の `app` のうち、使う部分。 */
export interface SingleInstanceApp {
  requestSingleInstanceLock(): boolean;
  quit(): void;
  on(event: 'second-instance', listener: () => void): void;
}

/** 前に出すために使う、`BrowserWindow` の部分。 */
export interface RevealableWindow {
  isMinimized(): boolean;
  restore(): void;
  focus(): void;
}

/**
 * ウィンドウを前面に出す。最小化されていると `focus` だけでは復帰しないので、先に `restore` を
 * 呼ぶ。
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
  /** ロックを取らない（E2E とスモークテスト用）。 */
  readonly skipLock: boolean;
  /** 2 つ目の起動を検出したとき（`second-instance`）に実行する前面化処理。 */
  readonly onSecondInstance: () => void;
  /** 観測用ログの出力関数（コンソールなど）。任意。 */
  readonly log?: (message: string) => void;
}

/**
 * ロックを取る。
 *
 * @returns 起動を続けてよければ `true`。`false` なら、もう `app.quit()` を呼んである。
 * 呼び出し側は、ウィンドウを作ってはならない。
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
