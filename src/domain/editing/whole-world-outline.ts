// 点が 0 個の外周（世界の全部）の書き方を、1 通りにそろえる（技術方針 §6.27）。同じ土地に
// 2 つの書き方があると、選んで動かせる海岸線と輪の数え方が変わる。
//
// 点が 0 個の外周は、一周の線が 1 本も無い土地だけに使う。一周の線があれば、その線を外周にする。
// 集合演算の結果は初めからこの書き方なので、集合演算の外で輪を足し引きした記録だけを通せばよい。

import { createAnchorSnapshot } from '../anchor';
import { withEntrySnapshot } from '../anchor-series';
import type { WorldCoordinate } from '../coordinate';
import { FEATURE_KIND, withLeafShape } from '../feature';
import type { VertexId } from '../ids';
import type { DomainProject } from '../persistence/serialize';
import {
  createHoleRing,
  createShape,
  createTerritoryRing,
  isWholeWorldOutline,
  RING_KIND,
  type HoleRing,
  type Ring,
  type Shape,
} from '../ring';
import { getVertex } from '../vertex';
import { oppositeSide } from '../world-ring/circling-draft';
import { southIsOuter } from '../world-ring/world-area-ops';
import { circlingRing, isReadableRing, worldRingsOverlap, type CirclingRing } from '../world-ring/world-ring';

/**
 * 点が 0 個の外周が一周の穴を持つとき、その穴の線を外周に入れ替えた形を返す。ほかの穴は新しい外周に
 * 付け替え、入れ替えた穴の中の飛び地は最上位の領土にする。輪の番号と頂点は変えない。直す所が無い
 * 場合や、穴が読み取れない・重なっている場合は、同じ参照のまま返す。
 */
export function canonicalWholeWorld(shape: Shape, coordinateOf: (id: VertexId) => WorldCoordinate | undefined): Shape {
  const whole = shape.rings.find(isWholeWorldOutline);
  if (whole === undefined) return shape;
  const circling: { readonly hole: HoleRing; readonly ring: CirclingRing }[] = [];
  for (const hole of shape.rings) {
    if (hole.kind !== RING_KIND.Hole || hole.parentRingId !== whole.id || hole.circlingSide === undefined) continue;
    const points = hole.vertexIds.flatMap((id) => coordinateOf(id) ?? []);
    const ring = circlingRing(points, hole.circlingSide);
    if (points.length === 0 || points.length !== hole.vertexIds.length || !isReadableRing(ring)) return shape;
    circling.push({ hole, ring });
  }
  const [first, second, ...others] = circling;
  if (first === undefined || others.length > 0) return shape;
  let outer = first;
  if (second !== undefined) {
    if (first.ring.poleSide === second.ring.poleSide || worldRingsOverlap(first.ring, second.ring)) return shape;
    const [south, north] = first.ring.poleSide === 'south' ? [first, second] : [second, first];
    outer = southIsOuter(south.ring, north.ring, { outers: [], holes: [] }) ? south : north;
  }
  const { id, vertexIds } = outer.hole;
  return createShape(shape.rings.flatMap((ring): readonly Ring[] => {
    if (ring === whole) return [];
    if (ring === outer.hole) return [createTerritoryRing(id, vertexIds, undefined, oppositeSide(outer.ring.poleSide))];
    if (ring.parentRingId === whole.id) return [createHoleRing(ring.id, ring.vertexIds, id, ring.circlingSide)];
    if (ring.parentRingId === id) return [createTerritoryRing(ring.id, ring.vertexIds, undefined, ring.circlingSide)];
    return [ring];
  }));
}

/**
 * 記録の全部を {@link canonicalWholeWorld} に通す。直す所の無い錨・系列・プロジェクトは、
 * 同じ参照のまま返す。
 */
export function withCanonicalWholeWorld(project: DomainProject): DomainProject {
  let changed = false;
  const histories = project.histories.map((history) => {
    let touched = false;
    const entries = history.series.entries.map((entry) => {
      const { features, vertices } = entry.anchor.snapshot;
      let rewritten = false;
      const next = features.map((feature) => {
        if (feature.kind !== FEATURE_KIND.Leaf) return feature;
        const shape = canonicalWholeWorld(feature.shape, (id) => getVertex(vertices, id)?.coordinate);
        if (shape === feature.shape) return feature;
        rewritten = true;
        return withLeafShape(feature, shape);
      });
      if (!rewritten) return entry;
      touched = true;
      return withEntrySnapshot(entry, createAnchorSnapshot(next, vertices));
    });
    if (!touched) return history;
    changed = true;
    return { ...history, series: { entries } };
  });
  return changed ? { ...project, histories } : project;
}
