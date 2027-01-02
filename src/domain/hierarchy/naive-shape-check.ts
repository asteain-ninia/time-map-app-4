// 集約地物の形の検査（`checkAggregateShapes`）を、単純に書いたもの。テストだけが使い、
// 本体と同じ違反を返すことを確かめる。下位領域を並びの順に 1 つずつ足し、前の結果は使い回さない。
//
// 足すたびに基準の経度を取り直すので、下位領域の全体が経度 210 度を超えると、並びで形が変わる。
// それより狭い入力で比べる。

import { alignMultiPolygon, referenceLonForMultiPolygon } from '../geo/index';
import { subdivideLongEdges } from '../geo/long-edge';
import { isOk, settledUnion } from '../geometry/boolean-ops';
import type { GeoMultiPolygon } from '../geometry/types';
import type { VertexStore } from '../vertex';

import { directChildIds, walkToRoot, type Forest } from './forest';
import { resolveFeatureArea } from './resolve-shape';
import { HIERARCHY_VIOLATION, type HierarchyViolation } from './validate';

function naiveUnion(a: GeoMultiPolygon, b: GeoMultiPolygon): GeoMultiPolygon | undefined {
  const ref = a.length > 0 ? referenceLonForMultiPolygon(a) : referenceLonForMultiPolygon(b);
  const merged = settledUnion(alignMultiPolygon(a, ref), alignMultiPolygon(b, ref));
  return isOk(merged) ? subdivideLongEdges(merged.result) : undefined;
}

/** 1 つずつ足す和。 */
function naiveUnionAll(areas: readonly GeoMultiPolygon[]): GeoMultiPolygon | undefined {
  let acc: GeoMultiPolygon = [];
  for (const area of areas) {
    const merged = naiveUnion(acc, area);
    if (merged === undefined) return undefined;
    acc = merged;
  }
  return acc;
}

/** すべての集約地物を、単純な実装で調べる（違反の種類・地物 id・並びは本体と同じ決まり）。 */
export function naiveCheckAggregateShapes(forest: Forest, store: VertexStore): HierarchyViolation[] {
  const out: HierarchyViolation[] = [];
  for (const id of forest.orderedIds) {
    const childIds = directChildIds(forest, id);
    if (childIds.length === 0) continue;
    if (walkToRoot(forest, id).cyclic) continue;
    const areas: GeoMultiPolygon[] = [];
    let failed = false;
    for (const childId of childIds) {
      const area = resolveFeatureArea(forest, store, childId);
      if (area.status === 'failed') {
        failed = true;
        break;
      }
      areas.push(area.area);
    }
    if (failed || naiveUnionAll(areas) === undefined) {
      out.push({ kind: HIERARCHY_VIOLATION.ShapeUnresolved, featureIds: [id] });
    }
  }
  return out;
}
