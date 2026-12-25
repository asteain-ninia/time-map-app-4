// U40: 中央地図のポインター入力を振り分ける純粋モジュールである（FR-09）。
//
// 現在のモード、押されたポインターボタン、および当たり判定結果から、操作の行き先（パン、
// 選択・編集への委譲、追加への委譲、コンテキストメニューへの委譲、または無視）をここ 1 か所で
// 決定する。DOM、ストア、Canvas に依存しない純粋モジュールである。
// 命令的な制御クラス（`PointerDispatcher`）が生のイベントを正規化してこのモジュールへ渡し、
// 返された行き先に応じて各依存先（U17 のカメラ、U22 の選択、U20 の追加・コンテキストメニュー）へ
// 処理を振り分ける。判定を純粋関数に保つことで、モード × ボタン × 当たり判定対象の全組み合わせを
// Node 上で網羅的に単体テストできる（NFR 5.8、受け入れ基準 3 / 7）。
//
// 教訓 5.9「排他分岐が重要処理をスキップしていないか確認する」（引用:「排他的な条件分岐が、
// 他の重要な処理をスキップさせていないか確認する。選択優先順位と、同時選択/排他選択を明確に
// 定義する。」）。ここでは、行き先を（モード、ボタン、当たり判定結果）の組み合わせから 1 回だけ
// 決定する。後続の処理で再判定せず、表示文字列にも依存しない。
// これにより、中ボタンのパン分岐が左ボタンの選択・追加開始やボタン解放時の後処理を妨げない
// （受け入れ基準 3）。条件分岐は排他的な近道ではなく、組み合わせ表として網羅する。
//
// 教訓 5.19「分岐識別子は型定義・定数・ファクトリを経由する」。
// ポインターボタンと行き先は定数（`PointerButton` / `DISPATCH_TARGET`）で定義し、
// モードごとのパン割り当ては `PAN_BUTTONS` を単一の真実源として参照する。
// これにより、ボタン、モード、行き先の値を生の文字列リテラルで直接書くことを防ぐ
// （受け入れ基準 1）。

import { EDIT_MODE, type EditMode } from '../state/session';
import { HIT_KIND, type HitResult } from '../../domain/selection';

// --- ポインターボタン（正規化されたボタン識別子） ---------------------------
//
// ブラウザーの `PointerEvent` にはボタンを表す 2 種類の値がある。
// `button` はこのイベントで状態が変わったボタン（down / up で使用）、`buttons` は現在押されている
// ボタンのビットマスク（move で使用）である。振り分けで扱う 3 つのボタンだけを分類し、
// それ以外は `Other` としてパンや選択を開始しない。

export const POINTER_BUTTON = {
  /** 主ボタン（左ボタン）。 */
  Left: 'left',
  /** 補助ボタン（中ボタン／ホイール）。 */
  Middle: 'middle',
  /** 副ボタン（右ボタン）。コンテキストメニューの要求に使う。 */
  Right: 'right',
  /** その他のボタン（戻る・進む・消しゴムなど）。パンも選択も開始しない。 */
  Other: 'other',
} as const;

export type PointerButton = (typeof POINTER_BUTTON)[keyof typeof POINTER_BUTTON];

/**
 * DOM の `PointerEvent.button` の値（0 が左、1 が中、2 が右）を {@link PointerButton} に分類する。
 * 呼び出し側が生の数値を直接比較しないよう、このファクトリ関数を経由させる（教訓 5.19）。
 * 未知の値は `Other` に写像する。
 */
export function pointerButtonFromCode(code: number): PointerButton {
  switch (code) {
    case 0:
      return POINTER_BUTTON.Left;
    case 1:
      return POINTER_BUTTON.Middle;
    case 2:
      return POINTER_BUTTON.Right;
    default:
      return POINTER_BUTTON.Other;
  }
}

// --- モードとパンボタンの対応表（パン割り当ての単一の真実源、FR-09） --------
//
// 受け入れ基準 1: モードとボタンによるパン割り当ては 1 つの表から導出する。
// すべてのパン判定（および将来の「このモードでこのボタンはパンになるか」の問い合わせ）は
// `PAN_BUTTONS` を参照する。規則の複製は持たない。
//
// - View モード: 左または中ドラッグでパンする。U20 により編集が全面的に無効化されているため、
//   左ボタンのパンが選択や編集と衝突することはない（受け入れ基準 5）。
// - Add モード: 中ボタンのみパンする。左ボタンは点の配置や追加操作に使う。
// - Edit モード: 中ボタンのみパンする。左ボタンは U22 が制御する選択、頂点ドラッグ、
//   範囲選択に使う。パンを中ボタンに限定することで、1 回の `pointerdown` がパンと選択の両方を同時に
//   開始しないことを構造的に保証する（受け入れ基準 5）。
//   例外は「選択」ツールと「動かす」ツールの左ボタンである（B114 / 裁定 2026-11-01、
//   `decideDispatch` の `leftPan`）。この表はツールを知らないため、その例外は入力の 1 項目として
//   受け取る。
const PAN_BUTTONS: Readonly<Record<EditMode, ReadonlySet<PointerButton>>> = {
  [EDIT_MODE.View]: new Set([POINTER_BUTTON.Left, POINTER_BUTTON.Middle]),
  [EDIT_MODE.Add]: new Set([POINTER_BUTTON.Middle]),
  [EDIT_MODE.Edit]: new Set([POINTER_BUTTON.Middle]),
};

/**
 * 指定したモードで指定したボタンがパンを開始するかを、単一の対応表 {@link PAN_BUTTONS} から参照して
 * 返す（受け入れ基準 1）。パン割り当てを調べる関数はこれだけとする。
 * 振り分け処理やテストもモードごとの規則を書き直さず、この関数を使用する。
 */
export function panStartsFor(mode: EditMode, button: PointerButton): boolean {
  return PAN_BUTTONS[mode].has(button);
}

// --- 振り分けの行き先（行き先の単一定義） -----------------------------------

export const DISPATCH_TARGET = {
  /** カメラのパンを開始する。パンの一連の処理は U40 が担当する。 */
  Pan: 'pan',
  /** U22 の選択、頂点ドラッグ、範囲選択へ委譲する（Edit モードの左ボタン）。 */
  SelectEdit: 'selectEdit',
  /** 地物の追加操作へ委譲する（Add モードの左ボタン）。 */
  Add: 'add',
  /** U20 のコンテキストメニュー処理へ委譲する（全モードの右ボタン）。 */
  ContextMenu: 'contextMenu',
  /** 何もしない（未対応のボタンなど）。 */
  Ignore: 'ignore',
} as const;

export type DispatchTarget =
  (typeof DISPATCH_TARGET)[keyof typeof DISPATCH_TARGET];

/**
 * 編集モードで左ボタンを押したとき、押した場所に応じて地図をパンするかどうかを指定する（B114 / 裁定
 * 2026-11-01）。「読むだけ」と同じくパンへ送り、動かさずに離したときだけ選択として解決する
 * （`PointerDispatcher.pointerUp`）。
 *
 * - 「選択」: 両方とも真。左ドラッグは常に地図の移動になり、動かさず離せば選択になる。
 * - 「動かす」: 空白領域から押したときだけ真。地物の上から押したときは地物の移動になる。
 * - 「頂点」: 両方とも偽。空白領域からドラッグすると頂点の範囲選択になる。
 */
export interface LeftPanRule {
  readonly fromEmpty: boolean;
  /**
   * 空白領域以外（地物本体）から押したときにパンするかどうか。
   * 頂点や辺を操作するツールでは偽にする。
   */
  readonly fromFeature: boolean;
}

/**
 * 振り分け判定に必要な入力である。現在のモード（U20 から取得）、押されたボタン、
 * および当たり判定結果（U17 / U22）を保持する。当たり判定結果は、後続の編集モード左ボタン処理が地物
 * 本体・頂点・空白領域ごとに分岐できるように含めている。
 * ただしここでの行き先はいずれも `SelectEdit` であり、U40 は委譲するだけである。
 * 具体的な選択操作の優先順位は U22 が決定し、ここで再判定はしない（教訓 5.30 過剰共有の戒め）。
 */
export interface DispatchInput {
  readonly mode: EditMode;
  readonly button: PointerButton;
  readonly hit: HitResult;
  /** 編集モードの左ボタンで地図をパンする条件（{@link LeftPanRule}）。省略した場合はパンしない。 */
  readonly leftPan?: LeftPanRule;
}

/**
 * モード、ボタン、当たり判定結果の組み合わせから行き先を 1 つに決定する単一の関数である
 * （受け入れ基準 3）。1 回の押下は必ず 1 か所だけに振り分けられ、同じ `pointerdown` がパンと選択の
 * 両方へ流れることはない（受け入れ基準 5）。規則は以下のとおりである。
 *
 * - 右ボタン: どのモードでも `ContextMenu` とし、パンしない。
 * - そのモードの `PAN_BUTTONS` に含まれるボタン: `Pan` とする。
 * - 編集モードの左ボタンで、押した位置に対応する `leftPan` の項目が真の場合: `Pan` とする（B114 /
 *   裁定 2026-11-01）。
 * - 上記以外の左ボタン: Add モードでは `Add`、Edit モードでは `SelectEdit` とする。
 *   View モードの左ボタンは上記のパン判定で既に処理されるためここには到達しない。
 *   View モードでは編集が無効であり、選択や追加の行き先は無い。
 * - その他: `Ignore` とする。
 *
 * パン割り当ては {@link panStartsFor} から取得するため、モードとボタンの対応表をこの関数内で書き
 * 直さない（単一の真実源、受け入れ基準 1）。`hit` は入力に含め、テストで網羅的に変化させる。
 * ここで行き先を変えるのは上記の `leftPan` の場合だけであり、それ以外では委譲先の U22 が消費する
 * データである。シグネチャに含めておくことで、層をまたぐデータ構造を固定している（教訓 5.34）。
 */
export function decideDispatch(input: DispatchInput): DispatchTarget {
  const { mode, button, hit } = input;

  // 右ボタンは常にコンテキストメニューの要求とし、パンにしない（受け入れ基準 3）。
  if (button === POINTER_BUTTON.Right) {
    return DISPATCH_TARGET.ContextMenu;
  }

  // 単一の対応表からパン割り当てを判定する（受け入れ基準 1）。
  // View モードの左ボタンが正しくパンになるよう、左ボタンの選択・追加の振り分けより前に確認する。
  if (panStartsFor(mode, button)) {
    return DISPATCH_TARGET.Pan;
  }

  // 残りの左ボタン処理はモードごとに異なり、共通化しない（教訓 5.30 過剰共有の戒め: Add モードの左
  // ボタンと Edit モードの左ボタンは別処理）。
  if (button === POINTER_BUTTON.Left) {
    if (mode === EDIT_MODE.Add) return DISPATCH_TARGET.Add;
    if (mode === EDIT_MODE.Edit) {
      const pans = hit.kind === HIT_KIND.Empty ? input.leftPan?.fromEmpty : input.leftPan?.fromFeature;
      return pans === true ? DISPATCH_TARGET.Pan : DISPATCH_TARGET.SelectEdit;
    }
  }

  return DISPATCH_TARGET.Ignore;
}

// --- ドラッグのしきい値（クリックとドラッグの単一判定、教訓 5.8） -----------

/**
 * 共通のドラッグ判定しきい値（CSS ピクセル単位）。押下から解放までの画面上の総移動量がこの値より
 * 小さければクリック（移動なし）、この値以上であればドラッグと判定する。
 * パン、選択、範囲選択のすべてがこの 1 つの判定を共有する（受け入れ基準 4、
 * 教訓 5.30 過少共有の戒め: しきい値は 3 つではなく 1 つにする）。
 * 4px は、クリック時の手ぶれと意図的なドラッグを区別するための、ポインター種別を問わない一般的な
 * 既定値である。
 */
export const DRAG_THRESHOLD_PX = 4;

/**
 * 画面座標の 2 点間の距離の 2 乗を返す純粋関数である。頻繁に呼ばれる `pointermove` 経路で毎回
 * `Math.sqrt` を実行しないよう、しきい値の 2 乗と比較するために使う。
 */
export function screenDistanceSq(
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
}

/**
 * 押下開始点（`ox`, `oy`）から現在点（`x`, `y`）までの移動量がドラッグのしきい値以上に達したかを
 * 返す。2 乗した値同士を比較するため、メモリ割り当てや `Math.sqrt` を発生させない。
 * 有限でない座標が含まれる場合は `false` を返す。これにより、異常な座標値によってクリックが誤って
 * ドラッグと判定されるのを防ぐ。
 */
export function exceedsDragThreshold(
  ox: number,
  oy: number,
  x: number,
  y: number,
  thresholdPx: number = DRAG_THRESHOLD_PX,
): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(ox) || !Number.isFinite(oy)) {
    return false;
  }
  return screenDistanceSq(ox, oy, x, y) >= thresholdPx * thresholdPx;
}

/** 頂点の当たり判定を組み立てる呼び出し側が同じ種別定数を使えるよう再エクスポートする。 */
export { HIT_KIND };
export type { HitResult, EditMode };
