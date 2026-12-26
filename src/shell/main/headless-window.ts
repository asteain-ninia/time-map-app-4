// E2E テストとスモークテストでウィンドウを「出さない」判断を行う純粋関数。
// Electron は import しない。開発ガイド §5.41 に従い、実物の束縛は合成ルート
// src/shell/main/index.ts が行う。
//
// 理由: E2E テストは 1 テストごとに Electron を 1 つ起動し、ワーカー 6 本で実行するため、
// 2 分間に数十個の Electron が立ち上がる。ウィンドウを `show()` するとそのたびに OS のフォーカスを
// 奪い、テストの実行中は PC で他の作業ができなくなる。前面ウィンドウのプロセス名を 200ms 間隔で
// 記録した実測では、`npm run e2e` の 1 周で前面が electron に 32 回移り、記録した時間の 4 割は
// electron が前面だった。修正後は 0 回になった。描画はもともとオフスクリーン
// （webPreferences.offscreen）であり、Playwright は CDP 経由でレンダラーを操作するため、
// E2E テストやスモークテストでウィンドウを表示する必要はない。
// 表示しなければフォーカスも奪われない。
//
// フラグは E2E_TEST / SMOKE_TEST / E2E_OFFSCREEN の 3 つがある。
// 「オフスクリーンで描くか」と「ウィンドウを出すか」は同じ 1 つの条件で決まる。
// 条件が 2 箇所に分かれて片方だけ修正される事故を避けるため、ここ 1 箇所に定義して両方から
// 参照する。
//
// 本番（フラグなし）の挙動は変わらない。従来どおり `ready-to-show` で `show()` を呼ぶ経路を通る。
//
// 層は shell/main である。Electron に依存しないため、headless-window.test.ts の単体テストで挙動を
// 検証できる。

/** 起動モードを決める 3 つのフラグ。環境変数の読み取りは合成ルート側が行う。 */
export interface HeadlessFlags {
  /** `E2E_TEST=1`: Playwright for Electron が実物を駆動する。投入口も開く。 */
  readonly e2eTest: boolean;
  /** `SMOKE_TEST=1`: 起動経路だけを機械的に検査して自動終了する。 */
  readonly smokeTest: boolean;
  /** `E2E_OFFSCREEN=1`: ウィンドウの表示は本番のままにし、描画だけオフスクリーンにする（F1）。 */
  readonly e2eOffscreen: boolean;
}

/**
 * 画面が不要な起動かどうか、つまりオフスクリーン描画にするかどうかを返す。
 * 3 つのフラグのいずれかが立っていれば真になる。`webPreferences.offscreen` の有無と、
 * 下の {@link windowRevealAction} の両方がこれを利用する。
 */
export function isHeadlessRun(flags: HeadlessFlags): boolean {
  return flags.e2eTest || flags.smokeTest || flags.e2eOffscreen;
}

/**
 * ウィンドウの表示方法。
 *
 * - `'show'`: `ready-to-show` で `show()` を呼ぶ。本番の唯一の経路である。
 * - `'keep-hidden'`: 何もしない。`show: false` のまま画面に出さず、フォーカスを奪わない。
 */
export type WindowRevealAction = 'show' | 'keep-hidden';

/** 画面が不要な起動ではウィンドウを表示しない。本番のみ表示する。 */
export function windowRevealAction(flags: HeadlessFlags): WindowRevealAction {
  return isHeadlessRun(flags) ? 'keep-hidden' : 'show';
}

/**
 * 親プロセスが終了したら自身も終了するかどうかを返す。`./parent-watch` で使う判定である
 * （`docs/実装済み.md` の B122）。Playwright が駆動する `E2E_TEST` のときだけ真にする。
 * スモークテストは自身で終了し、`E2E_OFFSCREEN` は本番の表示を確かめる起動なので、監視は設けない。
 */
export function shouldWatchParentProcess(flags: HeadlessFlags): boolean {
  return flags.e2eTest;
}
