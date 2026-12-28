// B728 の純粋な差の計算。採番・記録の書き込みは呼び手が一件ずつ行う。
// 一周する外周の内側に完全にある、互いに離れた普通の輪をまとめて引く。
// 条件が証明できない面では、元の順で一件ずつ引く。純粋。
import { finishProcessSteps } from '../finish-steps';
import { ringHasNoArea, ringHasZeroLengthEdge, ringSelfIntersects } from '../geometry/predicates';
import { storedCoordinate } from '../geo/seam';
import { POLE_SIDE } from '../ring';
import { vertexCoordKey } from '../vertex-weld';
import { toCell, toCellCoordinates } from '../geometry/quantize';
import type { GeoMultiPolygon, GeoRing } from '../geometry/types';
import {
  hasOneCellWidth, isCalculable, subtractWorldLandSteps, worldAreaOfPlanar, type WorldSubtraction,
} from './world-land';
import { circlingCourse, isWholeWorldRing, WORLD_RING_KIND, type WorldArea, type WorldRing } from './world-ring';

interface Interior {
  readonly area: WorldArea;
  readonly west: number;
  readonly east: number;
  readonly south: number;
  readonly north: number;
}
const MARGIN = 1e-6;
const MARGIN_CELLS = toCell(MARGIN);
/** 近接の検査自体が重い輪は束ねない。結果の正しさを省略して高速化しない。 */
const MAX_CLOSE_CANDIDATES = 250_000;

/** 格子の点 p と線分 ab の距離が余裕幅以内か。距離の比較だけなので平方根も浮動小数の許容差も不要。 */
function pointNearEdge(a: GeoRing[number], b: GeoRing[number], p: GeoRing[number]): boolean {
  const dx = BigInt(b.lon - a.lon);
  const dy = BigInt(b.lat - a.lat);
  const x = BigInt(p.lon - a.lon);
  const y = BigInt(p.lat - a.lat);
  const length2 = dx * dx + dy * dy;
  const along = x * dx + y * dy;
  const margin2 = BigInt(MARGIN_CELLS) ** 2n;
  if (along <= 0n) return x * x + y * y <= margin2;
  if (along >= length2) return (x - dx) ** 2n + (y - dy) ** 2n <= margin2;
  const cross = dx * y - dy * x;
  return cross * cross <= margin2 * length2;
}

/**
 * 交差しない輪の辺どうしの最短距離は、少なくともどちらかの端点で取れる。端点と、それを自身の端点として
 * 持たない辺との距離が、すべて余裕幅より大きいことを確かめる。隣接辺の共通の端点だけを除くので、細い
 * くびれ・鋭く折り返す先も対象。丸め後の組み直しでは半目盛り近い点を辺に乗せることがあるため、相手間で
 * 使っている余裕幅（10目盛り）以内のものは逐次へ戻す。近接候補の列挙は短い方の座標範囲に絞る。
 */
function wellSeparatedRing(points: GeoRing): boolean {
  if (points.length > MAX_CLOSE_CANDIDATES) return false;
  const cells = toCellCoordinates(points);
  const sorted = {
    lon: cells.map((_, i) => i).sort((i, j) => cells[i]!.lon - cells[j]!.lon),
    lat: cells.map((_, i) => i).sort((i, j) => cells[i]!.lat - cells[j]!.lat),
  };
  const range = (axis: 'lon' | 'lat', min: number, max: number): readonly [number, number] => {
    const lower = (value: number): number => {
      let lo = 0;
      let hi = cells.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (cells[sorted[axis][mid]!]![axis] < value) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    return [lower(min), lower(max + 1)];
  };
  let examined = 0;
  for (let i = 0; i < cells.length; i++) {
    const j = (i + 1) % cells.length;
    const a = cells[i]!, b = cells[j]!;
    const west = Math.min(a.lon, b.lon) - MARGIN_CELLS;
    const east = Math.max(a.lon, b.lon) + MARGIN_CELLS;
    const south = Math.min(a.lat, b.lat) - MARGIN_CELLS;
    const north = Math.max(a.lat, b.lat) + MARGIN_CELLS;
    const [fromLon, toLon] = range('lon', west, east);
    const [fromLat, toLat] = range('lat', south, north);
    const useLon = toLon - fromLon <= toLat - fromLat;
    const [from, to] = useLon ? [fromLon, toLon] : [fromLat, toLat];
    for (let k = from; k < to; k++) {
      if (++examined > MAX_CLOSE_CANDIDATES) return false;
      const at = sorted[useLon ? 'lon' : 'lat'][k]!;
      if (at === i || at === j) continue;
      const p = cells[at]!;
      if (p.lon < west || p.lon > east || p.lat < south || p.lat > north) continue;
      if (pointNearEdge(a, b, p)) return false;
    }
  }
  return true;
}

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
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  for (const p of points) {
    const stored = storedCoordinate(p);
    if (p.lon !== stored.lon || p.lat !== stored.lat) return undefined;
    west = Math.min(west, p.lon);
    east = Math.max(east, p.lon);
    south = Math.min(south, p.lat);
    north = Math.max(north, p.lat);
  }
  if (west <= -180 + MARGIN || east >= 180 - MARGIN || east - west >= 180 ||
      south <= -90 + MARGIN || north >= 90 - MARGIN || !wellSeparatedRing(points)) return undefined;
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
function* groupedInteriorSteps(
  subject: WorldArea,
  clips: readonly WorldArea[],
  maxClipsPerGroup: number,
): Generator<void, WorldArea | undefined, void> {
  if (!Number.isSafeInteger(maxClipsPerGroup) || maxClipsPerGroup < 1) return undefined;
  const piece = subject[0];
  if (subject.length !== 1 || piece === undefined || piece.holes.length !== 0 ||
      piece.outer.kind !== WORLD_RING_KIND.Circling || !isCalculable(subject) || clips.length < 2) {
    return undefined;
  }
  const outer = piece.outer;
  let edgeLat = outer.poleSide === POLE_SIDE.North ? -90 : 90;
  for (const p of outer.points) {
    edgeLat = outer.poleSide === POLE_SIDE.North ? Math.max(edgeLat, p.lat) : Math.min(edgeLat, p.lat);
  }
  const prepared: Interior[] = [];
  let pairs = 0;
  for (const clip of clips) {
    const next = interiorClip(clip);
    if (next === undefined) return undefined;
    if (!isWholeWorldRing(outer) &&
        (outer.poleSide === POLE_SIDE.North ? next.south <= edgeLat + MARGIN : next.north >= edgeLat - MARGIN)) {
      return undefined;
    }
    for (const prior of prepared) {
      if (!separated(prior, next)) return undefined;
      if ((pairs += 1) % 1024 === 0) yield;
    }
    prepared.push(next);
    yield;
  }
  // 経度順の範囲を少数ずつ引く。各範囲の穴は互いに離れているので、増え続ける穴を次の集合演算に渡さない。
  prepared.sort((a, b) => a.west - b.west || a.south - b.south);
  const holes: WorldRing[] = [];
  let canonicalOuter: WorldRing | undefined;
  const ownKeys = ringKeys(outer);
  for (let i = 0; i < prepared.length; i += maxClipsPerGroup) {
    const group = prepared.slice(i, i + maxClipsPerGroup);
    const cut = yield* subtractWorldLandSteps(subject, group.flatMap(({ area }) => area));
    const got = cut.kind === 'ok' && cut.area.length === 1 ? cut.area[0] : undefined;
    if (got === undefined || got.outer.kind !== WORLD_RING_KIND.Circling || got.outer.poleSide !== outer.poleSide ||
        !sameKeys(ringKeys(got.outer), ownKeys) || got.holes.length !== group.length ||
        got.holes.some((hole) => hole.kind !== WORLD_RING_KIND.Ordinary)) return undefined;
    const expected = group.map(({ area }) => JSON.stringify(ringKeys(area[0]!.outer))).sort();
    const actual = got.holes.map((hole) => JSON.stringify(ringKeys(hole))).sort();
    if (!sameKeys(expected, actual)) return undefined;
    if (canonicalOuter !== undefined && !rawRingEquals(canonicalOuter, got.outer)) return undefined;
    canonicalOuter ??= got.outer;
    holes.push(...got.holes);
    yield;
  }
  return [{ outer: canonicalOuter ?? outer, holes }];
}

/** 束で証明できなければ既存の逐次計算を使う。 */
export function* subtractWorldLandGroupedSteps(
  subject: WorldArea,
  clips: readonly WorldArea[],
  maxClipsPerGroup: number,
): Generator<void, WorldSubtraction, void> {
  if (!Number.isSafeInteger(maxClipsPerGroup) || maxClipsPerGroup < 1) return { kind: 'rejected' };
  const grouped = yield* groupedInteriorSteps(subject, clips, maxClipsPerGroup);
  return grouped === undefined ? yield* sequential(subject, clips) : { kind: 'ok', area: grouped };
}

/** 始点・向き・実際の座標まで比較する。格子の鍵だけを比較して記録を変えてはいけない。 */
function rawRingEquals(a: WorldRing, b: WorldRing): boolean {
  return a.kind === b.kind &&
    (a.kind !== WORLD_RING_KIND.Circling || (b.kind === WORLD_RING_KIND.Circling && a.poleSide === b.poleSide)) &&
    a.points.length === b.points.length &&
    a.points.every((p, i) => Object.is(p.lon, b.points[i]!.lon) && Object.is(p.lat, b.points[i]!.lat));
}

function rawAreaEquals(a: WorldArea, b: WorldArea): boolean {
  return a.length === b.length && a.every(({ outer, holes }, i) =>
    rawRingEquals(outer, b[i]!.outer) && holes.length === b[i]!.holes.length &&
    holes.every((hole, j) => rawRingEquals(hole, b[i]!.holes[j]!)));
}

/** 一回の同じ断面に限った差の覚え。次の入力が変わったら、その回の残りは一切使わない。 */
export interface GroupedWorldCuts {
  readonly next: (subject: WorldArea, clip: WorldArea) => WorldSubtraction | undefined;
}

/**
 * 元の行順の途中結果を返す。離れた輪を西端、南端の順で並べる。同じ西端の輪は緯度方向に離れている。
 * 外周と穴の座標は実際の集合演算で得たもの。前の行の書き込みが頂点・輪の順を変えた場合は
 * 覚えを失効させ、以後は呼び手の元の差に戻る。年や別の解決の間で共有しない。
 */
export function* prepareGroupedWorldCuts(
  subject: WorldArea,
  clips: readonly WorldArea[],
  maxClipsPerGroup = 8,
): Generator<void, GroupedWorldCuts | undefined, void> {
  if (clips.length < 2 || clips.length > 4096) return undefined;
  const outer = subject[0]?.outer;
  if (subject.length !== 1 || subject[0]!.holes.length !== 0 || outer?.kind !== WORLD_RING_KIND.Circling ||
      !isCalculable(subject)) return undefined;
  // 順に経度を進む海岸線なら、各経線で境界はただ一つ。穴と海岸線の間に別の交差が隠れない。
  // 戻る入り江や目盛り外の入力では、実際の引き算の答えが独立と断定しない。
  if (outer.points.some((p) => {
    const stored = storedCoordinate(p);
    return !Object.is(p.lon, stored.lon) || !Object.is(p.lat, stored.lat);
  })) return undefined;
  if (!isWholeWorldRing(outer)) {
    const course = circlingCourse(outer);
    if (course === undefined || !(course.slice(1).every((p, i) => p.lon > course[i]!.lon) ||
        course.slice(1).every((p, i) => p.lon < course[i]!.lon))) return undefined;
  }
  const west = (ring: WorldRing): number => ring.points.reduce((x, p) => Math.min(x, p.lon), Infinity);
  const south = (ring: WorldRing): number => ring.points.reduce((y, p) => Math.min(y, p.lat), Infinity);
  const order = (a: WorldRing, b: WorldRing): number => west(a) - west(b) || south(a) - south(b);
  const grouped = yield* groupedInteriorSteps(subject, clips, maxClipsPerGroup);
  const piece = grouped?.[0];
  if (piece === undefined) return undefined;
  const byKey = new Map(piece.holes.map((hole) => [JSON.stringify(ringKeys(hole)), hole]));
  const ordered = clips.map((clip) => byKey.get(JSON.stringify(ringKeys(clip[0]!.outer))));
  if (ordered.some((hole) => hole === undefined)) return undefined;
  // 集合演算の走査線は経度、同じ経度なら緯度の順に辺を確定し、RingOut.factory はその順に輪を作る。
  // 離れた矩形の穴は互いに接続する辺を持たない。同じ西端なら緯度の範囲自体が離れている。
  // 分けて求めた穴の向き・始点は集合演算の答えをそのまま使い、順もここで実際に確かめる。
  for (let i = 1; i < piece.holes.length; i += 1) {
    if (!(order(piece.holes[i - 1]!, piece.holes[i]!) < 0)) return undefined;
  }
  const rank = new Map(piece.holes.map((hole, i) => [hole, i]));
  let at = 0;
  let expected = subject;
  let valid = true;
  return {
    next(before, clip) {
      if (!valid || at >= clips.length || !rawAreaEquals(expected, before) || !rawAreaEquals(clips[at]!, clip)) {
        valid = false;
        return undefined;
      }
      const holes = [...(at === 0 ? [] : expected[0]!.holes), ordered[at]!]
        .sort((a, b) => rank.get(a)! - rank.get(b)!);
      expected = [{ outer: piece.outer, holes }];
      at += 1;
      return { kind: 'ok', area: expected };
    },
  };
}

export const subtractWorldLandGrouped = (
  subject: WorldArea, clips: readonly WorldArea[], maxClipsPerGroup: number,
): WorldSubtraction => finishProcessSteps(subtractWorldLandGroupedSteps(subject, clips, maxClipsPerGroup));

/** 読み出した土地をここで球の輪郭にそろえる。幾何の外の記録や採番には触れない。 */
type CutLand = { readonly kind: 'world'; readonly shape: WorldArea } |
  { readonly kind: 'planar'; readonly shape: GeoMultiPolygon };
const asWorld = (land: CutLand): WorldArea => land.kind === 'world' ? land.shape : worldAreaOfPlanar(land.shape);

interface GroupedLandResult {
  readonly kind: 'ok';
  readonly land: { readonly kind: 'world'; readonly shape: WorldArea };
}
export interface GroupedLandCuts {
  readonly next: (subject: CutLand, clip: CutLand) => GroupedLandResult | undefined;
}

/** 相手が少ない年は今までの計算のまま。まとまりは一断面限りで、新しい年・やり直しに持ち越さない。 */
export function* prepareGroupedLandCuts(
  subject: CutLand | undefined,
  clips: readonly (CutLand | undefined)[],
): Generator<void, GroupedLandCuts | undefined, void> {
  if (subject?.kind !== 'world' || clips.length < 8 || clips.some((clip) => clip === undefined)) return undefined;
  // 長い海岸線では一度の集合演算に渡す相手を減らす。5860 点の計測で 8 枚より 6 枚の束の停止が短かった。
  // 実際の停止時間は計算の形と機械の負荷によって変わり、上限は保証しない。
  const groupSize = (subject.shape[0]?.outer.points.length ?? 0) >= 2000 ? 6 : 8;
  const cache = yield* prepareGroupedWorldCuts(subject.shape, clips.map((clip) => asWorld(clip!)), groupSize);
  if (cache === undefined) return undefined;
  let valid = true;
  return {
    next(before, clip) {
      if (!valid || before.kind !== 'world') {
        valid = false;
        return undefined;
      }
      const result = cache.next(before.shape, asWorld(clip));
      return result?.kind === 'ok' ? { kind: 'ok', land: { kind: 'world', shape: result.area } } : undefined;
    },
  };
}
