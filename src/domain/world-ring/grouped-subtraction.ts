// B728 の計算部品。競合の解決・採番・記録の書き込みには結ばない。
// 一周する外周の内側に完全にある、互いに離れた普通の輪をまとめて引く。
// 条件が証明できない面では、元の順で一件ずつ引く。純粋。
import { finishProcessSteps } from '../finish-steps';
import { ringHasNoArea, ringHasZeroLengthEdge, ringSelfIntersects } from '../geometry/predicates';
import { storedCoordinate } from '../geo/seam';
import { POLE_SIDE } from '../ring';
import { vertexCoordKey } from '../vertex-weld';
import { hasOneCellWidth, isCalculable, subtractWorldLandSteps, type WorldSubtraction } from './world-land';
import { isWholeWorldRing, WORLD_RING_KIND, type WorldArea, type WorldRing } from './world-ring';

type Interior = { readonly area: WorldArea; readonly west: number; readonly east: number; readonly south: number; readonly north: number };
const MARGIN = 1e-6;

function* sequential(subject: WorldArea, clips: readonly WorldArea[]): Generator<void, WorldSubtraction, void> {
  let rest = subject;
  for (const clip of clips) {
    const result = yield* subtractWorldLandSteps(rest, clip);
    if (result.kind !== 'ok') return result;
    rest = result.area;
    yield;
  }
  return rest.length === 0 ? { kind: 'empty' } : { kind: 'ok', area: rest };
}

/** 角が格子上で、継ぎ目・極を通らず、幅のある普通の輪。範囲は辺まで包含する。 */
function interiorClip(area: WorldArea): Interior | undefined {
  const piece = area[0];
  if (area.length !== 1 || piece === undefined || piece.holes.length !== 0 ||
      piece.outer.kind !== WORLD_RING_KIND.Ordinary || !isCalculable(area) || !hasOneCellWidth(area)) return undefined;
  const points = piece.outer.points;
  if (ringHasNoArea(points, points) || ringHasZeroLengthEdge(points) || ringSelfIntersects(points)) return undefined;
  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
  for (const p of points) {
    const stored = storedCoordinate(p);
    if (p.lon !== stored.lon || p.lat !== stored.lat) return undefined;
    west = Math.min(west, p.lon); east = Math.max(east, p.lon);
    south = Math.min(south, p.lat); north = Math.max(north, p.lat);
  }
  if (west <= -180 + MARGIN || east >= 180 - MARGIN || east - west >= 180 || south <= -90 + MARGIN || north >= 90 - MARGIN) return undefined;
  return { area, west, east, south, north };
}
const separated = (a: Interior, b: Interior): boolean =>
  a.east + MARGIN < b.west || b.east + MARGIN < a.west ||
  a.north + MARGIN < b.south || b.north + MARGIN < a.south;

/** 向きと始点に頼らず、同じ格子の点を同じ輪が参照するか。 */
function ringKeys(ring: WorldRing): readonly string[] {
  const keys = ring.points.map(vertexCoordKey);
  if (keys.length < 2) return keys;
  // 同じ輪かを、点の集合だけでなく巡回の順でも確かめる。
  const at = keys.reduce((best, key, i) => key < keys[best]! ? i : best, 0);
  const forward = keys.map((_, i) => keys[(at + i) % keys.length]!);
  const reverse = keys.map((_, i) => keys[(at + keys.length - i) % keys.length]!);
  return JSON.stringify(forward) <= JSON.stringify(reverse) ? forward : reverse;
}
const sameKeys = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((key, i) => key === b[i]);

/**
 * 一周する外周だけの土地から互いに離れた相手を引く候補。
 * どの相手も海岸線の緯度範囲より極の側にあり、相手同士の外接矩形も離れている場合だけ、経度順の小範囲を
 * 元の外周から独立に引く。各結果が外周そのまま、引く輪と同じ頂点を持つ穴だけであることも確認する。
 * 条件外の材料（継ぎ目・接触・穴・斜めの海岸線との交差など）は元の順の引き算。時間の上限は保証しない。
 */
export function* subtractWorldLandGroupedSteps(
  subject: WorldArea,
  clips: readonly WorldArea[],
  maxClipsPerGroup: number,
): Generator<void, WorldSubtraction, void> {
  if (!Number.isSafeInteger(maxClipsPerGroup) || maxClipsPerGroup < 1) return { kind: 'rejected' };
  const piece = subject[0];
  if (subject.length !== 1 || piece === undefined || piece.holes.length !== 0 ||
      piece.outer.kind !== WORLD_RING_KIND.Circling || !isCalculable(subject) || clips.length < 2) {
    return yield* sequential(subject, clips);
  }
  const outer = piece.outer;
  let edgeLat = outer.poleSide === POLE_SIDE.North ? -90 : 90;
  for (const p of outer.points) edgeLat = outer.poleSide === POLE_SIDE.North ? Math.max(edgeLat, p.lat) : Math.min(edgeLat, p.lat);
  const prepared: Interior[] = [];
  let pairs = 0;
  for (const clip of clips) {
    const next = interiorClip(clip);
    if (next === undefined ||
        (!isWholeWorldRing(outer) && (outer.poleSide === POLE_SIDE.North ? next.south <= edgeLat + MARGIN : next.north >= edgeLat - MARGIN))) {
      return yield* sequential(subject, clips);
    }
    for (const prior of prepared) {
      if (!separated(prior, next)) return yield* sequential(subject, clips);
      if ((pairs += 1) % 1024 === 0) yield;
    }
    prepared.push(next);
    yield;
  }
  // 経度順の範囲を少数ずつ引く。各範囲の穴は互いに離れているので、増え続ける穴を次の集合演算に渡さない。
  prepared.sort((a, b) => a.west - b.west || a.south - b.south);
  const holes: WorldRing[] = [];
  const ownKeys = ringKeys(outer);
  for (let i = 0; i < prepared.length; i += maxClipsPerGroup) {
    const group = prepared.slice(i, i + maxClipsPerGroup);
    const cut = yield* subtractWorldLandSteps(subject, group.flatMap(({ area }) => area));
    const got = cut.kind === 'ok' && cut.area.length === 1 ? cut.area[0] : undefined;
    if (got === undefined || got.outer.kind !== WORLD_RING_KIND.Circling || got.outer.poleSide !== outer.poleSide ||
        !sameKeys(ringKeys(got.outer), ownKeys) || got.holes.length !== group.length ||
        got.holes.some((hole) => hole.kind !== WORLD_RING_KIND.Ordinary)) return yield* sequential(subject, clips);
    const expected = group.map(({ area }) => JSON.stringify(ringKeys(area[0]!.outer))).sort();
    const actual = got.holes.map((hole) => JSON.stringify(ringKeys(hole))).sort();
    if (!sameKeys(expected, actual)) return yield* sequential(subject, clips);
    holes.push(...got.holes);
    yield;
  }
  return { kind: 'ok', area: [{ outer, holes }] };
}

export const subtractWorldLandGrouped = (subject: WorldArea, clips: readonly WorldArea[], maxClipsPerGroup: number): WorldSubtraction =>
  finishProcessSteps(subtractWorldLandGroupedSteps(subject, clips, maxClipsPerGroup));
