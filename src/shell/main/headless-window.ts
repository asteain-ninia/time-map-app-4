// E2E とスモークテストで、ウィンドウを出さないかを決める。
//
// E2E はアプリを何十回も起動する。そのたびにウィンドウを出すと、フォーカスを奪い、その間この
// PC でほかの作業ができない。Playwright は、ウィンドウを出さなくても操作できる。
//
// 画面の外に描くことと、ウィンドウを出さないことは、同じ条件で決める。

/** 起動モードを決める 3 つのフラグ。環境変数の読み取りは合成ルート側が行う。 */
export interface HeadlessFlags {
  /** `E2E_TEST=1`: Playwright for Electron が実物を駆動する。投入口も開く。 */
  readonly e2eTest: boolean;
  /** `SMOKE_TEST=1`: 起動経路だけを機械的に検査して自動終了する。 */
  readonly smokeTest: boolean;
  /** `E2E_OFFSCREEN=1`: 検査用の口は開けず、画面の外に描く。ウィンドウも出さない。 */
  readonly e2eOffscreen: boolean;
}

/** ウィンドウを出さない起動か。3 つの印のどれかがあれば真。 */
export function isHeadlessRun(flags: HeadlessFlags): boolean {
  return flags.e2eTest || flags.smokeTest || flags.e2eOffscreen;
}

/**
 * ウィンドウの出し方。
 *
 * - `'show'`: `ready-to-show` で出す。本番はこちら。
 * - `'keep-hidden'`: 出さない。
 */
export type WindowRevealAction = 'show' | 'keep-hidden';

/** 画面が不要な起動ではウィンドウを表示しない。本番のみ表示する。 */
export function windowRevealAction(flags: HeadlessFlags): WindowRevealAction {
  return isHeadlessRun(flags) ? 'keep-hidden' : 'show';
}

/**
 * 親のプロセスが終わったら、自分も終わるか（`./parent-watch`）。Playwright が動かす
 * `E2E_TEST` のときだけ真。
 */
export function shouldWatchParentProcess(flags: HeadlessFlags): boolean {
  return flags.e2eTest;
}
