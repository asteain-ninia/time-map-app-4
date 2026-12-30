// 地図のクリックを選択へ反映する {@link SelectionPort}。
//
// 選択の規則は {@link reduceSelection} が持つ。ここは押下と解放の順に呼び、結果を
// {@link restoreSelection} で書く。
//
// 選択になるドラッグは、何も無い所から始めた矩形選択だけ（中の頂点は {@link RectangleResolver} で
// 探す）。頂点・地物・辺から始めたドラッグは編集の操作なので、ここでは何も選ばない。

import {
  HIT_KIND,
  SELECTION_EVENT,
  reduceSelection,
  type RectangleResolver,
  type SelectionState,
} from '../../domain/selection';
import type { WorldCoordinate } from '../../domain/coordinate';
import type { FeatureId } from '../../domain/ids';
import type { HitResult } from '../../domain/selection';
import type { ScreenPoint } from '../../render';
import type { PointerModifiers, SelectionPort } from './ports';

/** ストアに求める最小の口（テストで差し替えられるようにする）。 */
export interface SelectionStoreSeam {
  /** いまの選択を返す。 */
  getSelection(): SelectionState;
  /** 選択を丸ごと書き戻す。 */
  restoreSelection(selection: SelectionState): void;
  /** 地物の印を付け外しする（設計書 §D.2・§D.5）。ここで扱ったら真。何も無い所は null。 */
  tryToggleMarkedFeature?(featureId: FeatureId | null): boolean;
}

/** 地図の中の点を世界の座標へ直す。clientX/clientY を受ける ScreenToWorld とは別のもの。 */
export type SurfacePointToWorld = (point: ScreenPoint) => WorldCoordinate;

/**
 * {@link SelectionPort} を作る。ディスパッチャは start、move（0 回以上）、end の順に呼び、選択は
 * end で決まる。
 *
 * `rectangle` を省くと、矩形の中に頂点が無いものとして扱う。
 */
export function createLiveSelectionPort(
  seam: SelectionStoreSeam,
  screenToWorld: SurfacePointToWorld,
  rectangle?: RectangleResolver,
): SelectionPort {
  // 直近の押下時の情報を保持する。未操作または適用済みのときは null である。
  let pressed: {
    readonly hit: HitResult;
    readonly at: WorldCoordinate;
    readonly shift: boolean;
    readonly mark: boolean;
  } | null = null;

  return {
    start(hit: HitResult, point: ScreenPoint, modifiers: PointerModifiers): void {
      pressed = { hit, at: screenToWorld(point), shift: modifiers.shift, mark: modifiers.ctrl || modifiers.meta };
    },
    move(): void {
      // 途中の表示はしない。選択は、離したときに決まる。
    },
    end(point: ScreenPoint, wasDrag: boolean): void {
      const press = pressed;
      pressed = null;
      if (press === null) return;
      // 頂点・地物・辺を押したドラッグは編集の操作なので、選択を変えない。
      const isEmptyPress = press.hit.kind === HIT_KIND.Empty;
      if (wasDrag && !isEmptyPress) return;
      // Ctrl/⌘ とクリックで印を付け外しする。選択は変えない。
      if (!wasDrag && press.mark &&
          (press.hit.kind === HIT_KIND.FeatureBody || press.hit.kind === HIT_KIND.Empty) &&
          seam.tryToggleMarkedFeature?.(press.hit.kind === HIT_KIND.FeatureBody ? press.hit.featureId : null)) return;
      // ドラッグなら離した位置を渡し、矩形選択にする。クリックなら押した位置を渡す。離した位置を
      // 渡すと、小さなぶれで矩形選択になってしまう。
      const releaseAt: WorldCoordinate = wasDrag ? screenToWorld(point) : press.at;
      const base = seam.getSelection();
      const down = reduceSelection(base, {
        kind: SELECTION_EVENT.PointerDown,
        at: press.at,
        hit: press.hit,
        shiftHeld: press.shift,
      });
      const up = reduceSelection(
        down,
        { kind: SELECTION_EVENT.PointerUp, at: releaseAt },
        rectangle === undefined ? {} : { rectangle },
      );
      seam.restoreSelection(up);
    },
    cancel(): void {
      // 中断された操作である。保存していた押下情報を破棄し、選択状態は変更しない。
      pressed = null;
    },
  };
}
