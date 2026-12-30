// 穴・飛び地の追加と削除は、より新しい年の歴史の錨には反映しない（所有者の決定）。そのことを
// 知らせる文を作る。確定した後の形から数えるので、重なりの解決で元に戻った分は含めない。

import { FEATURE_KIND, isDirectDomainLeaf, type LeafFeature } from '../../domain/feature';
import { LONGITUDE_PERIOD, wholeTurnsOver } from '../../domain/geo/seam';
import { effectiveParentId } from '../../domain/hierarchy/effective-parent';
import { buildForest } from '../../domain/hierarchy/forest';
import { laterShapesOf } from '../../domain/hierarchy/sole-direct-domain';
import type { FeatureId } from '../../domain/ids';
import { createShape, createTerritoryRing, isWholeWorldOutline, RING_KIND, type Ring } from '../../domain/ring';
import { multiPolygonBBox } from '../../domain/spatial/bbox';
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
 * 形の中の、`ring` と同じ輪。番号か、頂点のつながりのどちらかが同じなら、同じ輪とみなす。
 * 2 つに分かれた輪の片方は、番号が変わるため。世界全体の外周は、番号が同じでも海岸線と
 * 同じとはみなさない。
 */
function sameRingIn(leaf: LeafFeature, ring: Ring): Ring | undefined {
  const cycle = comparableCycle(ring.vertexIds).join(' ');
  return leaf.shape.rings.find((r) =>
    isWholeWorldOutline(r) === isWholeWorldOutline(ring) && (r.id === ring.id || comparableCycle(r.vertexIds).join(' ') === cycle));
}

/**
 * 輪の番号が、2 つの記録の間で引き継がれているか。下位領域を合わせて 1 枚の面にした記録などでは、
 * すべての番号が変わる。
 */
const ringIdsCarried = (a: LeafFeature, b: LeafFeature): boolean =>
  a.shape.rings.some((ring) => b.shape.rings.some((other) => other.id === ring.id));

/**
 * 輪が囲む範囲。中の輪は見ない。`side` は、一周する輪の中とみなす極の側。頂点を引けなければ
 * undefined。
 */
const insideOf = (ring: Ring, vertices: VertexStore, side = ring.circlingSide): WorldArea | undefined =>
  resolveWorldArea(createShape([createTerritoryRing(ring.id, ring.vertexIds, undefined, side)]), vertices);

/** 輪が海岸線になる海があるか。穴と、世界を一周する領土の輪にある。 */
const bordersSea = (ring: Ring): boolean =>
  ring.kind === RING_KIND.Hole || (ring.circlingSide !== undefined && !isWholeWorldOutline(ring));

/** {@link bordersSea} の輪が囲む海。穴なら中、一周する領土の輪なら反対の極の側。 */
const seaOf = (ring: Ring, vertices: VertexStore): WorldArea | undefined =>
  insideOf(ring, vertices, ring.kind === RING_KIND.Hole || ring.circlingSide === undefined ? ring.circlingSide : oppositeSide(ring.circlingSide));

/** 土地が広がったか。海を消したときは広がり、飛び地や外周を消したときは広がらない。 */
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
 * 輪の番号が続いていない新しい年の形に、`at` で消した輪の範囲が残っているか。
 * `sea` なら海のまま、そうでなければ土地のまま残っているかを見る。計算できなければ、
 * 残っているとする。
 *
 * 海は、消した海と重なる所のうち、同じ国の下位領域の土地になっていない所が残っているかで決める。
 * 下位領域のある所も直轄領の穴になるが、そこは国の土地なので。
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
    // 世界を一周する海は、平面に開くと極の側が分からなくなるので、輪のまま重ねる。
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
 * `at` で消した輪が、新しい年の形に残っているか。同じ輪があれば残っている。ただし直轄領の海は、
 * 国のほかの下位領域で埋まっていれば、残っているとしない。同じ輪が無くても、直轄領は土地で比べる。
 * 穴が 2 つに分かれた年などは、外周の番号だけが引き継がれるため。
 */
function remains(root: DomainRoot, ring: Ring, sea: boolean, at: { readonly before: DomainRoot; readonly time: TimePoint }, was: LeafFeature, leaf: LeafFeature, year: TimePoint): boolean {
  const same = sameRingIn(leaf, ring);
  if (same === undefined) return (isDirectDomainLeaf(leaf) || !ringIdsCarried(was, leaf)) && landRemains(root, ring, sea, at, leaf, year);
  return !isDirectDomainLeaf(leaf) || landRemains(root, same, sea, { before: root, time: year }, leaf, year);
}

/** 穴・飛び地の変更が、より新しい年に反映されていないことを伝える文。無ければ空。 */
export function ringEditNotInNewerText(before: DomainRoot, after: DomainRoot, featureId: FeatureId, at: TimePoint): string {
  const [was, now] = [featureByIdAt(before, at, featureId), featureByIdAt(after, at, featureId)];
  if (was?.kind !== FEATURE_KIND.Leaf || now?.kind !== FEATURE_KIND.Leaf) return '';
  // 点が 0 個の外周は、海を消した結果なので数えない。海と一緒に無くなった飛び地も数えない。
  const added = now.shape.rings.filter((ring) => sameRingIn(was, ring) === undefined && !isWholeWorldOutline(ring));
  const filled = landGrew(was, now, verticesAt(before, at), verticesAt(after, at));
  const removed = was.shape.rings.filter((ring) => sameRingIn(now, ring) === undefined && (!filled || bordersSea(ring)));
  const without = laterShapesOf(after.histories, featureId, at, calendar).filter(({ leaf, start }) =>
    added.some((ring) => sameRingIn(leaf, ring) === undefined) || removed.some((ring) =>
      remains(after, ring, filled || ring.kind === RING_KIND.Hole, { before, time: at }, was, leaf, start)));
  const first = without[0];
  return first === undefined
    ? ''
    : APP_STRINGS.ringEditNotInNewer(
        formatTimePoint(at), formatTimePoint(first.start), without.length, ANCHOR_EDIT_STRINGS.openButton,
      );
}
