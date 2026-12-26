// 集約地物の形の検査（`checkAggregateShapes`）の素直な組み方。`*.test.ts` だけが読む。
//
// 集約地物ごとに、下位領域の面を並びの順に 1 つずつ足して和を作る（足すたびにそれまでの和の全体を
// 集合演算に通す）。和が作れなければ ShapeUnresolved。和の中の穴は隙間と数えない（所有者の答え
// 2026-12-11 の問 6）。前の検査の結果は使い回さない。本体の検査を速くしても同じ違反を返すことを、
// これと突き合わせて見る（`validate.reference.test.ts`、`deletion/eligibility.reference.test.ts`）。
//
// 足すたびに整列の基準経度を取り直すので、下位領域の全体が経度 210 度を超える集約地物では、並びに
// よって和の形が変わる（B231。本体は基準を集約地物ごとに 1 つ決める）。突き合わせはそれより狭い入力で行う。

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

/** 全部の集約地物を、素直な組み方で調べる（違反の種類・地物 id・並びは本体と同じ決まり）。 */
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
