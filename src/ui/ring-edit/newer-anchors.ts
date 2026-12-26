// 穴・飛び地の追加・削除を、同じ地物のより新しい年の歴史の錨へ反映していないことの知らせ（B669。所有者の裁定
// 2026-12-26: 反映しない。ほかの錨から項目を写す操作で、利用者が反映する）。直接の確定と、重なりの解決を通った確定の
// 両方が同じこの 1 本を通る。確定の結果の形から数えるので、解決で元に戻った追加では何も言わない。

import { FEATURE_KIND, type LeafFeature } from '../../domain/feature';
import { LONGITUDE_PERIOD, wholeTurnsOver } from '../../domain/geo/seam';
import { effectiveParentId } from '../../domain/hierarchy/effective-parent';
import { buildForest } from '../../domain/hierarchy/forest';
import type { FeatureId } from '../../domain/ids';
import { createShape, createTerritoryRing, RING_KIND, type Ring } from '../../domain/ring';
import { multiPolygonBBox } from '../../domain/spatial/bbox';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import type { VertexStore } from '../../domain/vertex';
import { leafWorldAreas } from '../../domain/world-ring/feature-world-area';
import { resolveWorldArea } from '../../domain/world-ring/recorded-shape';
import { subtractWorldLand, worldAreaOfPlanar, worldOverlap } from '../../domain/world-ring/world-land';
import { oneTurnRings, type WorldArea } from '../../domain/world-ring/world-ring';
import { calendar, type DomainRoot } from '../consistency-context';
import { featureByIdAt, featuresAt, verticesAt } from '../live-lookup';
import { ANCHOR_EDIT_STRINGS } from '../property/anchor-edit-strings';
import { comparableCycle } from '../same-records';
import { APP_STRINGS } from '../shell/strings';
import { formatTimePoint } from '../timeline/time-display';

/** 輪が形の中にあるか。重なりの解決は輪の番号を付け直すので、番号か頂点のつながりのどちらかが同じなら同じ輪とみなす。 */
function holds(leaf: LeafFeature, ring: Ring): boolean {
  const cycle = comparableCycle(ring.vertexIds).join(' ');
  return leaf.shape.rings.some((r) => r.id === ring.id || comparableCycle(r.vertexIds).join(' ') === cycle);
}

/** 輪の番号が 2 つの記録で続いているか。直轄領を区間ごとに作り直した記録では、全部の輪の番号が変わる（B683）。 */
const ringIdsCarried = (a: LeafFeature, b: LeafFeature): boolean =>
  a.shape.rings.some((ring) => b.shape.rings.some((other) => other.id === ring.id));

/** 輪が囲む範囲（中の輪は見ない）。頂点を引けなければ undefined。 */
const insideOf = (ring: Ring, vertices: VertexStore): WorldArea | undefined =>
  resolveWorldArea(createShape([createTerritoryRing(ring.id, ring.vertexIds, undefined, ring.circlingSide)]), vertices);

/** 2 つの範囲の外接の矩形が重なるか。 */
function boxesMeet(a: WorldArea, b: WorldArea): boolean {
  const [boxA, boxB] = [multiPolygonBBox(oneTurnRings(a)), multiPolygonBBox(oneTurnRings(b))];
  if (boxA === undefined || boxB === undefined) return false;
  const turns = boxA.maxX - boxA.minX >= LONGITUDE_PERIOD ? 1 : wholeTurnsOver(boxA.minX, boxA.maxX, boxB.minX, boxB.maxX).length;
  return turns > 0 && boxA.minY <= boxB.maxY && boxB.minY <= boxA.maxY;
}

/**
 * 輪の番号が続いていない、より新しい年 `year` の形 `leaf` に、`at` で削除した輪 `ring` の土地が、穴のまま（飛び地なら
 * 土地のまま）残っているか。計算できなければ、残っていると答える。
 *
 * 穴は、削除した穴と重なる穴のうち、同じ国の下位領域の土地になっていない所が残っているかで決める。その年に下位領域が
 * ある所も直轄領の穴になるが、国の土地なので、穴が残っているとは言わない。
 */
function landRemains(root: DomainRoot, ring: Ring, at: { readonly before: DomainRoot; readonly time: TimePoint }, leaf: LeafFeature, year: TimePoint): boolean {
  const vertices = verticesAt(root, year);
  const removed = insideOf(ring, verticesAt(at.before, at.time));
  if (removed === undefined) return true;
  if (ring.kind !== RING_KIND.Hole) {
    const land = resolveWorldArea(leaf.shape, vertices);
    return land === undefined || worldOverlap(removed, land)?.length !== 0;
  }
  let nation: readonly WorldArea[] | undefined;
  return leaf.shape.rings.some((hole) => {
    if (hole.kind !== RING_KIND.Hole) return false;
    const inside = insideOf(hole, vertices);
    const common = inside === undefined ? undefined : worldOverlap(removed, inside);
    if (common === undefined) return true;
    if (common.length === 0) return false;
    if (nation === undefined) {
      const forest = buildForest(featuresAt(root, year));
      nation = leafWorldAreas(forest, vertices, [effectiveParentId(leaf, forest.byId) ?? leaf.id]) ?? [];
    }
    let sea = worldAreaOfPlanar(common);
    for (const land of nation) {
      if (!boxesMeet(sea, land)) continue;
      const rest = subtractWorldLand(sea, land);
      if (rest.kind === 'empty') return false;
      if (rest.kind === 'ok') sea = rest.area;
    }
    return true;
  });
}

/** `at` の穴・飛び地の変更が、より新しい年の歴史の錨に反映されていないことの文。言うことが無ければ空文字。 */
export function ringEditNotInNewerText(before: DomainRoot, after: DomainRoot, featureId: FeatureId, at: TimePoint): string {
  const [was, now] = [featureByIdAt(before, at, featureId), featureByIdAt(after, at, featureId)];
  if (was?.kind !== FEATURE_KIND.Leaf || now?.kind !== FEATURE_KIND.Leaf) return '';
  const added = now.shape.rings.filter((ring) => !holds(was, ring));
  const removed = was.shape.rings.filter((ring) => !holds(now, ring));
  const entries = after.histories.find((h) => h.featureId === featureId)?.series.entries ?? [];
  const without = entries.filter((entry) => {
    if (compare(entry.start, at, calendar) <= 0) return false;
    const leaf = entry.anchor.snapshot.features.find((f) => f.id === featureId);
    return leaf?.kind === FEATURE_KIND.Leaf &&
      (added.some((ring) => !holds(leaf, ring)) || removed.some((ring) =>
        holds(leaf, ring) || (!ringIdsCarried(was, leaf) && landRemains(after, ring, { before, time: at }, leaf, entry.start))));
  });
  const first = without[0];
  return first === undefined
    ? ''
    : APP_STRINGS.ringEditNotInNewer(
        formatTimePoint(at), formatTimePoint(first.start), without.length, ANCHOR_EDIT_STRINGS.openButton,
      );
}
