// 集約地物の形の検査（`checkAggregateShapes`）の素直な組み方。`*.test.ts` だけが読む。
//
// 集約地物ごとに、下位領域の面を並びの順に 1 つずつ足して和を作り（足すたびにそれまでの和の全体を
// 集合演算に通す）、和の穴から下位領域自身の穴を引いた残りを隙間とする。前の検査の結果は使い回さない。
// 本体の検査を速くしても同じ違反を返すことを、これと突き合わせて見る
// （`validate.reference.test.ts`、`deletion/eligibility.reference.test.ts`）。
//
// 足すたびに整列の基準経度を取り直すので、下位領域の全体が経度 210 度を超える集約地物では、並びに
// よって本当の隙間を見落とす（B231。本体は基準を集約地物ごとに 1 つ決める）。突き合わせはそれより
// 狭い入力で行う。

import { alignMultiPolygon, referenceLonForMultiPolygon } from '../geo/index';
import { subdivideLongEdges } from '../geo/long-edge';
import { difference, isOk, union } from '../geometry/boolean-ops';
import { isMultiPolygonEmpty, type GeoMultiPolygon, type GeoPolygon } from '../geometry/types';
import type { VertexStore } from '../vertex';

import { directChildIds, walkToRoot, type Forest } from './forest';
import { resolveFeatureArea } from './resolve-shape';
import { HIERARCHY_VIOLATION, type HierarchyViolation } from './validate';

function refOf(a: GeoMultiPolygon, b: GeoMultiPolygon): number {
  return a.length > 0 ? referenceLonForMultiPolygon(a) : referenceLonForMultiPolygon(b);
}

function naiveUnion(a: GeoMultiPolygon, b: GeoMultiPolygon): GeoMultiPolygon | undefined {
  const ref = refOf(a, b);
  const merged = union(alignMultiPolygon(a, ref), alignMultiPolygon(b, ref));
  return isOk(merged) ? subdivideLongEdges(merged.result) : undefined;
}

function naiveDifference(a: GeoMultiPolygon, b: GeoMultiPolygon): GeoMultiPolygon | undefined {
  const ref = refOf(a, b);
  const diff = difference(alignMultiPolygon(a, ref), alignMultiPolygon(b, ref));
  return isOk(diff) ? subdivideLongEdges(diff.result) : undefined;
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

function naiveHoles(area: GeoMultiPolygon): GeoMultiPolygon | undefined {
  const filled: GeoPolygon[] = [];
  for (const piece of area) {
    const outer = piece[0];
    if (outer !== undefined) filled.push([outer]);
  }
  return naiveDifference(filled, area);
}

function naiveGap(childAreas: readonly GeoMultiPolygon[]): boolean | undefined {
  const childUnion = naiveUnionAll(childAreas);
  if (childUnion === undefined) return undefined;
  const unionHoles = naiveHoles(childUnion);
  if (unionHoles === undefined) return undefined;
  if (isMultiPolygonEmpty(unionHoles)) return false;
  const own: GeoMultiPolygon[] = [];
  for (const area of childAreas) {
    const holes = naiveHoles(area);
    if (holes === undefined) return undefined;
    if (!isMultiPolygonEmpty(holes)) own.push(holes);
  }
  const ownHoles = naiveUnionAll(own);
  if (ownHoles === undefined) return undefined;
  const residual = naiveDifference(unionHoles, ownHoles);
  if (residual === undefined) return undefined;
  return !isMultiPolygonEmpty(residual);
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
    const gap = failed ? undefined : naiveGap(areas);
    if (gap === undefined) {
      out.push({ kind: HIERARCHY_VIOLATION.ShapeUnresolved, featureIds: [id] });
    } else if (gap) {
      out.push({ kind: HIERARCHY_VIOLATION.AggregateShapeMismatch, featureIds: [id, ...childIds] });
    }
  }
  return out;
}
