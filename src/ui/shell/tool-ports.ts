// 作図のツールが、ホストから受け取る関数の型。

import type { WorldCoordinate } from '../../domain/coordinate';
import type { Feature } from '../../domain/feature';
import type { FeatureId } from '../../domain/ids';
import type { TimePoint } from '../../domain/time/time-point';
import type { VertexStore } from '../../domain/vertex';
import type { TargetShape } from '../../render/reaffiliation-batch';

/** ポインタの位置を、地図の座標に変える。 */
export type ScreenToWorld = (clientX: number, clientY: number) => WorldCoordinate;

/**
 * 座標の下にある地物の id。無ければ null。
 *
 * 分割・輪郭・穴あけは、集約地物の中の下位領域も選べるように `leafAtPoint` を使う。
 * 結合・所属変更は、いま描かれている面を選ぶ `drawnAreaAt` を使う。
 */
export type FeatureAtPoint = (point: WorldCoordinate) => FeatureId | null;

/**
 * 末端の面の形。存在しないか末端でなければ undefined。{@link FeatureAtPoint} と同じ箇所から
 * 取得するため、強調する形と切られる形は一致する。
 */
export type ResolveLeafShape = (featureId: FeatureId) => TargetShape | undefined;

/** 地物の、確定の年の形。集約地物は、下の末端の形を並べて返す。存在しないか面でなければ空。 */
export type ResolveShapes = (featureId: FeatureId) => readonly TargetShape[];

/** ホストが `onCommitted` を渡さないときの既定。 */
export const NOOP_COMMITTED = (): void => {
};

/** 地物を id から引く。末端かどうかはツールの側で確かめる。 */
export type ResolveFeature = (featureId: FeatureId) => Feature | undefined;

/** ツールの年に存在する地物。 */
export type ResolveFeatures = () => readonly Feature[];

/**
 * その年の記録にある地物。{@link ResolveFeatures} に出ない、下位領域が存在しない集約地物も含む。
 * 結合の結果と、所属変更の移動先の候補に使う。
 */
export type ResolveRecordedFeatures = () => readonly Feature[];

/** ツールの年の頂点の表。 */
export type ResolveVertexStore = () => VertexStore;

/** ツールの年（現在時刻）。 */
export type ResolveAnchorTime = () => TimePoint;
