// E2E だけの入口の約束。`E2E_TEST=1` で起動したときだけ、ファイルを選ぶ画面を出さずに `.gimoza` を
// 開ける。
//
// - メインプロセスが、preload の起動の引数に印を足す。
// - preload は、印があるときだけ、入口があることを画面へ伝える。
// - 画面（`ui/e2e/harness.ts`）は、伝わったときだけ `window.__E2E__` を作る。
//
// 本番では印が付かないので、何も公開しない。読み込みは、ドラッグ＆ドロップと同じ道を通る。

/** メインプロセスから preload へ渡す印。 */
export const E2E_HARNESS_ARGV_FLAG = '--tmap-e2e-harness';

/** preload が画面に公開する名前（`window.timeMapE2E`）。 */
export const E2E_HARNESS_BRIDGE_KEY = 'timeMapE2E';

/** プリロードが公開する E2E ブリッジの型。有効であることを示すプロパティだけを持つ。 */
export interface E2eHarnessBridge {
  readonly harness: true;
}

/** E2E なら印、そうでなければ空の配列。`webPreferences.additionalArguments` に渡す。 */
export function e2eHarnessAdditionalArguments(e2eTest: boolean): readonly string[] {
  return e2eTest ? [E2E_HARNESS_ARGV_FLAG] : [];
}

/** 起動の引数に印があるか。 */
export function isE2eHarnessArgv(argv: readonly string[]): boolean {
  return argv.includes(E2E_HARNESS_ARGV_FLAG);
}

/** preload が公開した入口があれば返す。形が違えば、無いものとする。 */
export function readE2eHarnessBridge(host: object): E2eHarnessBridge | null {
  const candidate = (host as Record<string, unknown>)[E2E_HARNESS_BRIDGE_KEY];
  if (typeof candidate !== 'object' || candidate === null) return null;
  return (candidate as { harness?: unknown }).harness === true ? (candidate as E2eHarnessBridge) : null;
}
