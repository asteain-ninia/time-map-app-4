// 穴・飛び地の追加・削除を、同じ地物のより新しい年の歴史の錨へ反映していないことの通知（B669。所有者の裁定
// 2026-12-26: 反映しない。ほかの錨から項目を写す操作で、利用者が反映する）。直接の確定と、重なりの解決を通った確定の
// 両方がこの同じ処理を通る。確定後の形状から数えるため、解決で元に戻った追加については通知を出さない。

import { FEATURE_KIND, isDirectDomainLeaf, type LeafFeature } from '../../domain/feature';
import { LONGITUDE_PERIOD, wholeTurnsOver } from '../../domain/geo/seam';
import { effectiveParentId } from '../../domain/hierarchy/effective-parent';
import { buildForest } from '../../domain/hierarchy/forest';
import { shapeOwnerAt } from '../../domain/hierarchy/sole-direct-domain';
import type { FeatureId } from '../../domain/ids';
import { createShape, createTerritoryRing, isWholeWorldOutline, RING_KIND, type Ring } from '../../domain/ring';
import { multiPolygonBBox } from '../../domain/spatial/bbox';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import type { VertexStore } from '../../domain/vertex';
import { oppositeSide } from '../../domain/world-ring/circling-draft';
import { BOOLEAN_OP } from '../../domain/geometry/boolean-ops';
import { leafWorldAreas } from '../../domain/world-ring/feature-world-area';
import { resolveWorldArea } from '../../domain/world-ring/recorded-shape';
import { combineWorldAreas } from '../../domain/world-ring/world-area-ops';
import { subtractWorldLand, worldAreaOfPlanar, worldOverlap } from '../../domain/world-ring/world-land';
import { oneTurnRings, worldAreaDeg2, type WorldArea } from '../../domain/world-ring/world-ring';
import { calendar, type DomainRoot } from '../consistency-context';
import { existingFeaturesAt, featureByIdAt, verticesAt } from '../live-lookup';
import { ANCHOR_EDIT_STRINGS } from '../property/anchor-edit-strings';
import { comparableCycle } from '../same-records';
import { APP_STRINGS } from '../shell/strings';
import { formatTimePoint } from '../timeline/time-display';

/**
 * 形状の中の、`ring` と同じ輪。2 つに分かれた輪の片方などは新しい番号になるため、番号か頂点の接続関係のどちらかが
 * 同じなら同じ輪とみなす。世界全体の外周は、番号が同じでも海岸線と同じ輪とはみなさない。
 */
function sameRingIn(leaf: LeafFeature, ring: Ring): Ring | undefined {
  const cycle = comparableCycle(ring.vertexIds).join(' ');
  return leaf.shape.rings.find((r) =>
    isWholeWorldOutline(r) === isWholeWorldOutline(ring) && (r.id === ring.id || comparableCycle(r.vertexIds).join(' ') === cycle));
}

/**
 * 輪の番号が 2 つの記録で引き継がれているか。集約地物の一部の期間を、下位領域を合わせた 1 枚の面にした記録などでは、
 * すべての輪の番号が変わる。
 */
const ringIdsCarried = (a: LeafFeature, b: LeafFeature): boolean =>
  a.shape.rings.some((ring) => b.shape.rings.some((other) => other.id === ring.id));

/** 輪が囲む範囲（中の輪は見ない）。`side` は、一周する輪の中とみなす極の側。頂点を引けなければ undefined。 */
const insideOf = (ring: Ring, vertices: VertexStore, side = ring.circlingSide): WorldArea | undefined =>
  resolveWorldArea(createShape([createTerritoryRing(ring.id, ring.vertexIds, undefined, side)]), vertices);

/** 輪が海岸線になる海があるか。穴と、世界を一周する領土の輪にある。 */
const bordersSea = (ring: Ring): boolean =>
  ring.kind === RING_KIND.Hole || (ring.circlingSide !== undefined && !isWholeWorldOutline(ring));

/** {@link bordersSea} の輪が海岸線になる海。穴はその中、一周する領土の輪は反対の極の側。 */
const seaOf = (ring: Ring, vertices: VertexStore): WorldArea | undefined =>
  insideOf(ring, vertices, ring.kind === RING_KIND.Hole || ring.circlingSide === undefined ? ring.circlingSide : oppositeSide(ring.circlingSide));

/** 面の土地が広がったか。海を削除した確定では広がり、飛び地や外周を削除した確定では広がらない。 */
function landGrew(was: LeafFeature, now: LeafFeature, before: VertexStore, after: VertexStore): boolean {
  const [old, next] = [resolveWorldArea(was.shape, before), resolveWorldArea(now.shape, after)];
  return old !== undefined && next !== undefined && worldAreaDeg2(next) > worldAreaDeg2(old);
}

/** 2 つの範囲の外接の矩形が重なるか。 */
function boxesMeet(a: WorldArea, b: WorldArea): boolean {
  const [boxA, boxB] = [multiPolygonBBox(oneTurnRings(a)), multiPolygonBBox(oneTurnRings(b))];
  if (boxA === undefined || boxB === undefined) return false;
  const turns = boxA.maxX - boxA.minX >= LONGITUDE_PERIOD ? 1 : wholeTurnsOver(boxA.minX, boxA.maxX, boxB.minX, boxB.maxX).length;
  return turns > 0 && boxA.minY <= boxB.maxY && boxB.minY <= boxA.maxY;
}

/**
 * 輪の番号が続いていない、より新しい年 `year` の形 `leaf` に、`at` で削除した輪 `ring` の範囲が残っているか。`sea` なら
 * 海を削除したので海のまま、そうでなければ土地のまま残っているかを見る。計算できなければ、残っていると答える。
 *
 * 海は、削除した海と重なる海（穴の中と、世界を一周する海岸線の外側）のうち、同じ国の下位領域の土地になっていない所が
 * 残っているかで決める。その年に下位領域がある所も直轄領の穴になるが、国の土地なので、海が残っているとは言わない。
 */
function landRemains(root: DomainRoot, ring: Ring, sea: boolean, at: { readonly before: DomainRoot; readonly time: TimePoint }, leaf: LeafFeature, year: TimePoint): boolean {
  const vertices = verticesAt(root, year);
  const removed = (sea ? seaOf : insideOf)(ring, verticesAt(at.before, at.time));
  if (removed === undefined) return true;
  if (!sea) {
    const land = resolveWorldArea(leaf.shape, vertices);
    return land === undefined || worldOverlap(removed, land)?.length !== 0;
  }
  let nation: readonly WorldArea[] | undefined;
  return leaf.shape.rings.some((coast) => {
    if (!bordersSea(coast)) return false;
    const inside = seaOf(coast, vertices);
    const common = inside === undefined ? undefined : worldOverlap(removed, inside);
    if (common === undefined) return true;
    if (common.length === 0) return false;
    if (nation === undefined) {
      const forest = buildForest(existingFeaturesAt(root, year));
      nation = leafWorldAreas(forest, vertices, [effectiveParentId(leaf, forest.byId) ?? leaf.id]) ?? [];
    }
    // 世界を一周する海は、平面の多角形に展開すると極の側が判別できなくなるため、輪のまま重ね
    // 合わせる。
    const kept = combineWorldAreas(BOOLEAN_OP.Intersection, removed, inside!);
    let left = kept.ok ? kept.area : worldAreaOfPlanar(common);
    for (const land of nation) {
      if (!boxesMeet(left, land)) continue;
      const rest = subtractWorldLand(left, land);
      if (rest.kind === 'empty') return false;
      if (rest.kind === 'ok') left = rest.area;
    }
    return true;
  });
}

/**
 * `at` で削除した輪 `ring` が、より新しい年 `year` の形状 `leaf` に残っているか。同じ輪が引き継がれていれば
 * 残っている。ただし直轄領の海（`sea`）は、その年に国のほかの下位領域で埋まっていれば、海のまま
 * 残っているとはみなさない。同じ輪が無くても、直轄領は土地で比べる。穴が 2 つに分かれた年などは、外周だけ輪の番号が
 * 引き継がれ、穴は新しい番号になる。
 */
function remains(root: DomainRoot, ring: Ring, sea: boolean, at: { readonly before: DomainRoot; readonly time: TimePoint }, was: LeafFeature, leaf: LeafFeature, year: TimePoint): boolean {
  const same = sameRingIn(leaf, ring);
  if (same === undefined) return (isDirectDomainLeaf(leaf) || !ringIdsCarried(was, leaf)) && landRemains(root, ring, sea, at, leaf, year);
  return !isDirectDomainLeaf(leaf) || landRemains(root, same, sea, { before: root, time: year }, leaf, year);
}

/** `at` の穴・飛び地の変更が、より新しい年の歴史の錨に反映されていないことを伝える文。伝えることがなければ空文字。 */
export function ringEditNotInNewerText(before: DomainRoot, after: DomainRoot, featureId: FeatureId, at: TimePoint): string {
  const [was, now] = [featureByIdAt(before, at, featureId), featureByIdAt(after, at, featureId)];
  if (was?.kind !== FEATURE_KIND.Leaf || now?.kind !== FEATURE_KIND.Leaf) return '';
  // 点が 0 個の外周は、海を削除した結果なので、追加した輪に数えない。飛び地も、海と一緒に無くなったなら数えない。
  const added = now.shape.rings.filter((ring) => sameRingIn(was, ring) === undefined && !isWholeWorldOutline(ring));
  const filled = landGrew(was, now, verticesAt(before, at), verticesAt(after, at));
  const removed = was.shape.rings.filter((ring) => sameRingIn(now, ring) === undefined && (!filled || bordersSea(ring)));
  const owner = shapeOwnerAt(after.histories, featureId, at, calendar);
  const entries = after.histories.find((h) => h.featureId === owner)?.series.entries ?? [];
  const without = entries.filter((entry) => {
    if (compare(entry.start, at, calendar) <= 0) return false;
    const leaf = entry.anchor.snapshot.features.find((f) => f.id === owner);
    return leaf?.kind === FEATURE_KIND.Leaf &&
      (added.some((ring) => sameRingIn(leaf, ring) === undefined) || removed.some((ring) =>
        remains(after, ring, filled || ring.kind === RING_KIND.Hole, { before, time: at }, was, leaf, entry.start)));
  });
  const first = without[0];
  return first === undefined
    ? ''
    : APP_STRINGS.ringEditNotInNewer(
        formatTimePoint(at), formatTimePoint(first.start), without.length, ANCHOR_EDIT_STRINGS.openButton,
      );
}
