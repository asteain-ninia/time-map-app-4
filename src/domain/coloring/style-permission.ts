// U33 のスタイル編集権限と、自動／手動の切り替え規則である（FR-100 / FR-102、教訓 5.5 / 5.13）。
// UI の制御とコマンド側の検査の両方で同じ権限判定を使えるよう、純粋なドメインロジックとして
// 定義している。これにより、自動配色が有効な間に別経路から色が編集されることを防ぐ。
//
// 権限の単一規則（教訓 5.13）: 色の値（塗り色・選択色・透明度）は、自動配色が無効な場合にだけ
// 編集できる。有効な間は、ウィジェットごとではなく 1 か所で全編集経路を無効化し、
// ショートカットやコンテキストメニューから色が編集されるのを防ぐ。
// パレットのドロップダウンと自動配色のチェックボックスは色の値そのものの編集ではないため、
// どちらの状態でも操作できる。
//
// ON と OFF の遷移（教訓 5.5 の対概念の整合）:
// - OFF → ON: 色はシステムが決める値（自動）になる。呼び出し側は隣接関係から直ちに再配色する
//   （FR-100）。このモジュールは権限だけを返す。
// - ON → OFF: 直前に決まった自動配色を、手動編集の初期値としてそのまま維持する（破棄したり既定値に
//   戻したりしない、FR-100 / 教訓 5.5）。あわせて色の編集を有効にする。
//   `manualColorsOnDisable` がこの動作を表し、現在の自動配色の色を変更せずに返すため、
//   コマンドはそれを新しい手動値として書き込む。
//
// 純粋性（受け入れ基準6）: 純粋であり、状態を変更しない。

import type { Color, ColorInfo } from '../attributes';
import { withAutoColorEnabled, withFillColor, withSelectedColor } from '../attributes';
import { FEATURE_KIND, type FeatureKind } from '../feature';

/**
 * 境界色・自動配色・使用パレットが地図に反映される種類の地物かどうか（B586）。面情報だけが真。点情報と線情報は
 * 通常表示色と選択表示色だけで描き、隣接関係を扱わないので、この 3 つを変更しても地図は変わらない。自動配色が色を
 * 決めることもないので、許可が付いていても色の値を編集できる。集約地物の色も今は自動配色が決めないが、欄はほかの
 * 面情報と同じように表示する（国どうしを塗り分けるかは B587 で決める）。
 */
export function usesAreaStyle(kind: FeatureKind): boolean {
  return kind === FEATURE_KIND.Leaf || kind === FEATURE_KIND.Aggregate;
}

/**
 * 指定した自動配色フラグを持つ地物について、色の値（塗り色・選択色・透明度）を編集してよいかを
 * 返す。色編集の権限に関する単一の真実源（教訓 5.13）であり、自動配色が無効な場合にだけ編集を
 * 許可する。
 */
export function colorValuesEditable(autoColorEnabled: boolean): boolean {
  return !autoColorEnabled;
}

/**
 * パレットの選択欄を操作できるかを返す。ON・OFF のどちらの状態でも操作できる。
 * ON のときはパレット変更が新しい基準色での再配色につながり（一貫規約）、OFF のときはパレットが手動
 * 色に影響しないものの、色の値そのものの編集ではないため色編集の権限では制限しない。
 */
export function paletteSelectable(): boolean {
  return true;
}

/** 自動配色の有効・無効のチェックボックスを切り替えられるかを返す。常に true である。 */
export function autoColorToggleable(): boolean {
  return true;
}

/**
 * 自動配色を無効にしたときに残す塗り色・選択色を返す。既定値には戻さず、現在の自動配色の色を
 * 変更せずに維持する（FR-100 / 教訓 5.5）。`autoColorEnabled` をすでに false にした `ColorInfo` を
 * 返すため、呼び出し側はそのまま新しい手動の基準値として歴史の錨に書き込める。
 */
export function manualColorsOnDisable(current: ColorInfo): ColorInfo {
  return withAutoColorEnabled(current, false);
}

/**
 * 自動配色の結果（塗り色と派生した選択色）を地物の色情報に適用し、自動配色を有効にする。
 * OFF→ON の切り替え時や、有効中の再配色時に使う。「ON ならシステムが決めた色を使う」という規則が
 * 重複しないよう、自動配色を属性の値オブジェクトに書き込む処理を 1 か所にまとめている。
 */
export function applyAutoColors(
  current: ColorInfo,
  fillColor: Color,
  selectedColor: Color,
): ColorInfo {
  const withAuto = withAutoColorEnabled(current, true);
  const withFill = withFillColor(withAuto, fillColor);
  return withSelectedColor(withFill, selectedColor);
}
