// HB-15: 実際の処理を行う {@link SelectionPort} の実装である。
// 地図上のクリックを U22 の選択状態へ反映する。
//
// 理由（教訓 5.7 / 5.29）: コンポジションルートが地図のポインターディスパッチャに
// NOOP_SELECTION_PORT を渡していたため、編集モードでのクリックが U22 の単一の真実源である
// `store.selection` に届いていなかった。このアダプターがその接続を担う。
//
// 単一の真実源（教訓 5.29）を守るため、選択の規則をここで再実装しない。
// このアダプターは U22 の純粋関数 {@link reduceSelection} を PointerDown(hit) と PointerUp の順で
// 呼び出し、返ってきた {@link SelectionState} をストアの {@link restoreSelection} で書き戻す。
// そのため、U22 の仕様がそのまま適用される。
// - 地物本体をクリックしたとき: その地物を唯一のアクティブ地物にし、頂点選択セットを空にする。
//   これはリデューサーの onPointerDown における body 分岐の処理である。
//   Codex P1 の指摘のとおり、以前の setActiveFeature だけを呼ぶ経路では古い頂点選択セットが誤って
//   残っていた。
// - 頂点をクリックしたとき: 修飾キーなしではその頂点だけに置き換え、Shift キー併用では選択状態を
//   切り替える。FR-80 に従い修飾キーを反映する。Codex の指摘のとおり、以前の経路では Shift キーが
//   無視されていた。
// - 空白部分をクリックしたとき: アクティブ地物と頂点選択セットの両方をクリアする。
// - 空白部分をドラッグしたとき: ラバーバンドの矩形内にある頂点を範囲選択する。
//   FR-80 の必須要件であり、教訓 5.7 の配線欠落への対応である。
//   修飾キーなしでは選択を置き換え、Shift キー併用では追加する。
//   矩形内の頂点は、外部から注入する {@link RectangleResolver} で描画中の頂点から求める。
//   リデューサー自身は形状データを直接参照しない。
//
// 押下時の世界座標を保存しておき、解放時の処理でも同じ座標を使う。
// 空白以外の場所（頂点、地物本体、辺ハンドル）を押下した場合はクリックのみを対象とし、
// wasDrag が真なら選択状態を変更しない。これらのハンドルのドラッグは U24 の編集セッションに属する
// 操作であり、編集セッションのアダプターが担当する。このポートで二重に処理しないため、
// ラバーバンドの経路に入るのは空白部分を押下した場合だけである。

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

/**
 * このアダプターがストアに求める最小限の境界である。現在の U22 の選択状態の読み取りと、
 * 新しい選択状態の書き込み、および選択と別の対象チェックの入口を定義する。
 * ストア全体の構造に依存させず、ダミー実装で単体テストできるように部分的な型として切り出している
 * （教訓 5.34 契約越し）。対象チェックは選択の還元処理へは渡さない。
 */
export interface SelectionStoreSeam {
  /** 現在の U22 の選択状態を取得する（`store.getState().selection`）。 */
  getSelection(): SelectionState;
  /** U22 の選択状態全体を書き戻す（`store.restoreSelection`）。 */
  restoreSelection(selection: SelectionState): void;
  /** 選択と別の対象チェック（設計書 §D.2/D.5）。この局面で扱えば真。空白は null。 */
  tryToggleMarkedFeature?(featureId: FeatureId | null): boolean;
}

/** 地図の描画領域内の点を世界座標へ変換する。道具の clientX/clientY を受ける ScreenToWorld とは別の口。 */
export type SurfacePointToWorld = (point: ScreenPoint) => WorldCoordinate;

/**
 * 実際のストア上で U22 のリデューサーを駆動する {@link SelectionPort} を作成する。
 * ディスパッチャは start、必要に応じて複数回の move、end の順に呼び出す。
 * 解放時に {@link reduceSelection} を実行して結果を保存する。
 * - 空白以外（頂点、地物本体、辺）を押下した場合はクリックのみを対象とし、ドラッグでは何も
 *   選択しない。このドラッグ操作はパン移動や U24 の編集セッションが担当する。
 * - 空白部分を押下した場合は PointerDown(Empty) と PointerUp(at) を順に実行する。
 *   at と origin が同じクリックなら選択をクリアする。ドラッグなら at に解放時の世界座標を渡し、
 *   注入された {@link RectangleResolver} でラバーバンドの矩形選択を行う。
 *   FR-80 に従い、修飾キーなしでは選択を置き換え、Shift キー併用では追加する。
 *
 * `rectangle` はラバーバンド内の頂点を U22 が問い合わせるための、描画中の頂点の検索関数である。
 * 省略した場合、このポートは検索関数を使わない。その場合、空白ドラッグは矩形内に頂点がない
 * 扱いとなり、修飾キーなしのドラッグは選択をクリアし、Shift キー併用のドラッグは選択セットを
 * 変更しない。これにより、ラバーバンドを使わないクリック専用の単体テストや呼び出し側をそのまま
 * 維持できる。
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
      // ドラッグ中のプレビュー更新はここでは行わない。ドラッグ編集は編集セッションのアダプターが
      // 担当し、選択状態はポインターを離したときに U22 のリデューサーで確定する。
    },
    end(point: ScreenPoint, wasDrag: boolean): void {
      const press = pressed;
      pressed = null;
      if (press === null) return;
      // 頂点、地物本体、辺ハンドルなど空白以外の押下は、ここではクリックのみを対象とする。
      // これらのハンドルのドラッグは U24 の編集セッションに属する操作であり、
      // 編集セッションのアダプターが担当する（教訓 5.30 クリックとドラッグの単一判定）。
      // このポートで二重に処理しないようにする。ラバーバンド選択になるのは空白部分の
      // 押下だけなので、空白以外のドラッグでは何も選択しない。
      const isEmptyPress = press.hit.kind === HIT_KIND.Empty;
      if (wasDrag && !isEmptyPress) return;
      // Ctrl/⌘ とクリックで対象チェックを加除する。ドラッグ・頂点・辺の操作は
      // 今までどおりにし、印の操作では選択や右欄に触れない（B1205）。
      if (!wasDrag && press.mark &&
          (press.hit.kind === HIT_KIND.FeatureBody || press.hit.kind === HIT_KIND.Empty) &&
          seam.tryToggleMarkedFeature?.(press.hit.kind === HIT_KIND.FeatureBody ? press.hit.featureId : null)) return;
      // PointerUp の `at` に渡す解放時の世界座標である。空白ドラッグによるラバーバンド選択では、
      // ドラッグの対角の座標を渡す。これによりリデューサーは origin と at が異なると判定し、
      // 矩形選択として扱う。クリック時は押下時と同じ座標を渡す。
      // origin と at が等しくなるため、地物本体、頂点、空白のクリック規則がそのまま適用される。
      // クリック時に押下時の座標を使うことで、しきい値未満の微小なブレによって意図しない小さな
      // ラバーバンドが開くのを防ぐ。
      const releaseAt: WorldCoordinate = wasDrag ? screenToWorld(point) : press.at;
      // U22 のリデューサーを駆動する（単一の真実源、教訓 5.29）。
      // PointerDown(hit) で押下状態を記録する。空白なら作成中の矩形を記録し、
      // 頂点や地物本体ならクリック待ち状態にする。その後の PointerUp で選択を確定する。
      const base = seam.getSelection();
      const down = reduceSelection(base, {
        kind: SELECTION_EVENT.PointerDown,
        at: press.at,
        hit: press.hit,
        shiftHeld: press.shift,
      });
      // PointerUp を実行する。ラバーバンド選択では、注入した resolver で矩形内の頂点を求める（FR-80
      // 範囲選択）。クリック時は矩形選択の分岐に入らない。
      const up = reduceSelection(
        down,
        { kind: SELECTION_EVENT.PointerUp, at: releaseAt },
        rectangle === undefined ? {} : { rectangle },
      );
      seam.restoreSelection(up);
    },
    cancel(): void {
      // 中断された操作である。保存していた押下情報を破棄し、選択状態は変更しない（教訓 5.2）。
      pressed = null;
    },
  };
}
