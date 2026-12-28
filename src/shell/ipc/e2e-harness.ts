// E2E 専用のテストハーネスが層をまたいで共有する約束事（開発ガイド §5.33）。
//
// 目的: Playwright for Electron から実データ（.gimoza）をネイティブダイアログなしで読み込む経路を、
// E2E_TEST=1 のときだけ有効にする。
// 経路は 3 層を通る。
// - メインプロセス (shell/main/index.ts): E2E_TEST=1 のときだけ webPreferences.additionalArguments
//   にフラグを追加する
// - プリロード (shell/preload/index.ts): process.argv にフラグがあるときだけ contextBridge で E2E
//   ブリッジを公開する
// - レンダラー (ui/e2e/harness.ts): ブリッジがあるときだけ window.__E2E__ に操作を登録する
//
// フラグと公開名はこのファイルだけで定義し、両側の単体テスト（e2e-harness.test.ts / preload.test.ts
// / ui/e2e/harness.test.ts）で固定する。文字列が偶然一致することに頼らないためである。
//
// 本番ビルド（E2E_TEST 未設定）ではフラグが追加されないため、プリロードもレンダラーも何も
// 公開しない。ブリッジ自体は I/O を一切持たず、ハーネスが有効であることを示すだけである。
// 実際の読み込みはレンダラーが既存の typed IPC（LoadDropped）を通じて行う。
// IPC 契約（contract.ts）は変更していない。
//
// 層: shell/ipc。Electron を import しない純粋モジュールであり、レンダラーからも import できる。

/** メインプロセスからプリロードへ渡すフラグ。Chromium の switch と衝突しない名前にしている。 */
export const E2E_HARNESS_ARGV_FLAG = '--tmap-e2e-harness';

/** プリロードが contextBridge で公開する E2E ブリッジのグローバル名（`window.timeMapE2E`）。 */
export const E2E_HARNESS_BRIDGE_KEY = 'timeMapE2E';

/** プリロードが公開する E2E ブリッジの型。有効であることを示すプロパティだけを持つ。 */
export interface E2eHarnessBridge {
  readonly harness: true;
}

/**
 * メインプロセス側。E2E モードならフラグを、そうでなければ空配列を返す。
 * 戻り値は webPreferences.additionalArguments にそのまま渡す。
 * 本番では空配列となり、プリロードの argv には何も追加されない。
 */
export function e2eHarnessAdditionalArguments(e2eTest: boolean): readonly string[] {
  return e2eTest ? [E2E_HARNESS_ARGV_FLAG] : [];
}

/** プリロード側。process.argv にメインプロセスが追加したフラグがあるかを判定する。 */
export function isE2eHarnessArgv(argv: readonly string[]): boolean {
  return argv.includes(E2E_HARNESS_ARGV_FLAG);
}

/**
 * レンダラー側。グローバル（window）にプリロードが公開した E2E ブリッジがあれば返す。
 * `harness: true` でないなど形式が異なるものは、存在しないものとして扱う。
 */
export function readE2eHarnessBridge(host: object): E2eHarnessBridge | null {
  const candidate = (host as Record<string, unknown>)[E2E_HARNESS_BRIDGE_KEY];
  if (typeof candidate !== 'object' || candidate === null) return null;
  return (candidate as { harness?: unknown }).harness === true ? (candidate as E2eHarnessBridge) : null;
}
