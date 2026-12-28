// UI layer（一覧の印 → 地図の対象色）: **印を付けた地物を地図に出すための形を解く**
//（設計書 §D.5 / 反証 1-2）。
//
// **これが直すもの**: 対象色は面（末端）の形しか解いていなかったので、集約地物・点情報・
// 線情報に印を付けても **地図には何も出なかった**。印は「いま何をまとめて直そうと
// しているか」を見せるためのものなので、出ないと印を付けた実感が無い。
//
// 解き方は種別ごとに違う（設計書 §D.5 の「集約地物は子の外周で、点・線は自分の描画で」）:
//   - 末端（面） … 自分の形をそのまま。形を持ったまま下位領域を持つ地物は、下位領域の形も
//                  並べる（地図はその和を 1 つの面として描く）。
//   - 集約地物   … **下位領域（末端まで）それぞれの形**を出す。集約地物は自分の形を
//                  持たない（FR-35）ので、和を取り直すのではなく子の外周を並べる
//                  ―― 和は 400 件規模で重く、見た目もほぼ同じである。
//   - 点情報     … その頂点の位置。
//   - 線情報     … 頂点の列（2 点以上）。隣の頂点どうしを短いほうでつないだ経度に直す。
//
// 純粋（framework-free）。描画の色や太さは持たない（`buildMarkedHighlight` の仕事）。

import { FEATURE_KIND, type Feature } from '../../domain/feature';
import { unwrapRing } from '../../domain/geo/seam';
import { buildForest, descendantIds } from '../../domain/hierarchy/forest';
import type { FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/serialize';
import type { TimePoint } from '../../domain/time/time-point';
import type { TargetShape } from '../../render/reaffiliation-batch';
import { featuresAt, leafTargetShapeAt, verticesAt } from '../live-lookup';

/** 地図へ押し込むための、印の形の一式。 */
export interface MarkedDrawInputs {
  readonly markedShapes: readonly (TargetShape | undefined)[];
  readonly markedPoints: readonly ({ readonly lon: number; readonly lat: number } | undefined)[];
  readonly markedLines: readonly (
    | readonly { readonly lon: number; readonly lat: number }[]
    | undefined
  )[];
}

const EMPTY: MarkedDrawInputs = { markedShapes: [], markedPoints: [], markedLines: [] };

/**
 * 印を付けた地物を地図に表示するための形状を、種別ごとの処理で求める。存在しない地物はスキップする
 * （`undefined` は「出すものが無い」＝教訓 5.18）。
 */
export function markedDrawInputs(
  root: DomainProject,
  time: TimePoint,
  markedIds: Iterable<FeatureId>,
): MarkedDrawInputs {
  const ids = [...markedIds];
  if (ids.length === 0) return EMPTY;

  const features = featuresAt(root, time);
  const byId = new Map<FeatureId, Feature>(features.map((f) => [f.id, f]));
  const forest = buildForest(features);
  const store = verticesAt(root, time);

  const shapes: (TargetShape | undefined)[] = [];
  const points: ({ readonly lon: number; readonly lat: number } | undefined)[] = [];
  const lines: (readonly { readonly lon: number; readonly lat: number }[] | undefined)[] = [];

  for (const id of ids) {
    const feature = byId.get(id);
    if (feature === undefined) continue;
    switch (feature.kind) {
      case FEATURE_KIND.Leaf:
      case FEATURE_KIND.Aggregate:
        for (const bodyId of [id, ...descendantIds(forest, id)]) {
          // 自分の形を持つのは末端の地物だけ。集約地物・点・線はここで飛ばす。
          if (byId.get(bodyId)?.kind === FEATURE_KIND.Leaf) shapes.push(leafTargetShapeAt(root, time, bodyId));
        }
        break;
      case FEATURE_KIND.Point: {
        const v = store.byId.get(feature.vertexId);
        if (v !== undefined) points.push(v.coordinate);
        break;
      }
      case FEATURE_KIND.Line: {
        const pts = feature.vertexIds
          .map((vid) => store.byId.get(vid)?.coordinate)
          .filter((c): c is { readonly lon: number; readonly lat: number } => c !== undefined);
        // 保存された経度は -180〜180 度なので、日付変更線をまたぐ線は連続しない。地図の線と同じく、隣の頂点
        // どうしを短いほうでつないだ経度で渡す（B653）。
        if (pts.length >= 2) lines.push(unwrapRing(pts));
        break;
      }
    }
  }

  return { markedShapes: shapes, markedPoints: points, markedLines: lines };
}

/** 地物 1 件の、その年の面の形状（集約地物なら、その下の末端地物それぞれの形状。点・線・存在しない地物は空）。 */
export function featureShapesAt(root: DomainProject, time: TimePoint, featureId: FeatureId): readonly TargetShape[] {
  return markedDrawInputs(root, time, [featureId]).markedShapes.filter((s): s is TargetShape => s !== undefined);
}
