// U15: ZIP エントリパスの規約。単一の真実源としてここにだけ定義する（技術方針 2.12 / 注意点:
// エントリパス規約の二重定義禁止）。書き込み側の `buildTmap` と読み込み側の `readTmap`
// はどちらもこの定数を読み込み、パス文字列を各自に直書きしない。
// 往復テストでは片側だけを変更して壊れることを確認する（受け入れ基準1）。
//
// `.gimoza` ZIP コンテナの内部構成:
// - `manifest.json`: 先頭に version を持つ manifest JSON（FR-103/104）
// - `assets/basemap.img`: ベースマップ画像のバイト列（FR-103）
//
// 添付画像の領域（`assets/attachments/`）は持たない。2026-11-03 に FR-98 を作業メモと参照名に
// 改めたため、地物の資料の本文は本アプリの外が正本であり、本アプリは複製も保持もしない。
// 古いファイルにその領域があっても、読み込みは上の 2 つしか取り出さず、次の保存では書き出さない。
//
// shell 層の純粋な定数モジュール。Electron とファイルシステムには依存しない。

/** manifest JSON エントリの固定パス。 */
export const MANIFEST_ENTRY = 'manifest.json';

/** ベースマップ画像エントリの固定パス。 */
export const BASEMAP_ENTRY = 'assets/basemap.img';
