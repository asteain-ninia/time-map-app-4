// 印を付けた地物を、地図に色を付けるための形にする。
//
// 集約地物は自分の形を持たないので、下の末端の形を並べる。和は重いので取らない。形を持ったまま
// 下位領域を持つ地物は、下位領域の形も並べる。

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

/** 存在しない地物は飛ばす。 */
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
        // 日付変更線をまたぐ線がつながるように、隣の頂点どうしを短いほうでつないだ経度にする。
        if (pts.length >= 2) lines.push(unwrapRing(pts));
        break;
      }
    }
  }

  return { markedShapes: shapes, markedPoints: points, markedLines: lines };
}

/** 地物 1 件の、その年の面の形。集約地物なら下の末端の形。点・線・存在しない地物は空。 */
export function featureShapesAt(root: DomainProject, time: TimePoint, featureId: FeatureId): readonly TargetShape[] {
  return markedDrawInputs(root, time, [featureId]).markedShapes.filter((s): s is TargetShape => s !== undefined);
}
