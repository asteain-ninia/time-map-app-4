// 2 つの輪や面の位置関係を、格子の整数で正しく調べる。集合演算の検査（./invariants）も、
// 輪の入れ子（../ring-hierarchy ほか）も、ここを使う。
//
// 度のままでは比べない。斜めの辺の上の点がわずかにずれ、接しているだけの形が、交差にも内側にも
// 外側にもなる。整数なら許容差が要らず、1 目盛りより細い重なりも見つかる。格子の外の座標は、
// 丸めてから比べる。
//
// 輪の境界を、相手と触れる点で区切り、区間ごとに 1 点を調べる。交差が無ければ、区間の全体が相手の
// 内側・外側・境のどれかになる。頂点の位置と交差だけで決めると、相手の境界の 2 点を結ぶ辺が、
// へこんだ所の外を通るのを見落とす。

import type { WorldCoordinate } from '../coordinate';
import { cellRingSignedAreaX2, planarRingSignedAreaX2 } from '../geo/planar-area';
import { pointInCells, POINT_LOCATION, segmentRelation, SEGMENT_RELATION, type PointLocation } from './predicates';
import { toCellCoordinates } from './quantize';
import type { GeoPolygon, GeoRing } from './types';

/** 座標の格子の整数で表した範囲。 */
export interface CellBox {
  readonly west: number;
  readonly east: number;
  readonly south: number;
  readonly north: number;
}

/** 格子の整数にした輪。度の輪（{@link GeoRing}）と間違えないよう、型を分ける。 */
export interface CellRing {
  /** 頂点配列。`lon` と `lat` は度ではなく座標の格子の整数である。 */
  readonly cells: GeoRing;
  /** 頂点の外接矩形。空のリングでは undefined になる。 */
  readonly box: CellBox | undefined;
}

/** 座標の格子の整数に変換したポリゴン。インデックス 0 が外周、1 以降が穴である。 */
export type CellPolygon = readonly CellRing[];

export function toCellRing(ring: GeoRing): CellRing {
  return cellRingOf(toCellCoordinates(ring));
}

export function toCellPolygon(polygon: GeoPolygon): CellPolygon {
  return polygon.map(toCellRing);
}

/** リングを経度方向へ `cells` セル分だけずらす。整数演算なので丸め誤差は入らない。 */
export function shiftCellRing(ring: CellRing, cells: number): CellRing {
  return cells === 0 ? ring : cellRingOf(ring.cells.map(({ lon, lat }) => ({ lon: lon + cells, lat })));
}

export function shiftCellBox(box: CellBox, cells: number): CellBox {
  return { ...box, west: box.west + cells, east: box.east + cells };
}

function cellRingOf(cells: GeoRing): CellRing {
  if (cells.length === 0) return { cells, box: undefined };
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  for (const { lon, lat } of cells) {
    if (lon < west) west = lon;
    if (lon > east) east = lon;
    if (lat < south) south = lat;
    if (lat > north) north = lat;
  }
  return { cells, box: { west, east, south, north } };
}

/** 2 つの外接矩形が、境界での接触のみの場合を含めて重なるかを返す。 */
export function cellBoxesTouch(a: CellBox, b: CellBox): boolean {
  return a.west <= b.east && b.west <= a.east && a.south <= b.north && b.south <= a.north;
}

/** 連続した辺（始点が `from` 以上 `until` 未満）の外接矩形。多ければ半分ずつに分けて持つ。 */
interface EdgeBlock extends CellBox {
  readonly from: number;
  readonly until: number;
  readonly halves: readonly [EdgeBlock, EdgeBlock] | undefined;
}

/** これより辺の少ないリングは、まとめずに順に見る。 */
const MIN_BLOCK_EDGES = 16;

function edgeBox(cells: GeoRing, i: number): CellBox {
  const p = cells[i]!;
  const q = cells[(i + 1) % cells.length]!;
  return {
    west: Math.min(p.lon, q.lon),
    east: Math.max(p.lon, q.lon),
    south: Math.min(p.lat, q.lat),
    north: Math.max(p.lat, q.lat),
  };
}

function edgeBlock(cells: GeoRing, from: number, until: number): EdgeBlock {
  const mid = Math.floor((from + until) / 2);
  const halves = until - from > MIN_BLOCK_EDGES / 2 ? ([edgeBlock(cells, from, mid), edgeBlock(cells, mid, until)] as const) : undefined;
  let { west, east, south, north } = halves?.[0] ?? edgeBox(cells, from);
  const include = (box: CellBox): void => {
    west = Math.min(west, box.west);
    east = Math.max(east, box.east);
    south = Math.min(south, box.south);
    north = Math.max(north, box.north);
  };
  if (halves !== undefined) include(halves[1]);
  else for (let i = from + 1; i < until; i += 1) include(edgeBox(cells, i));
  return { from, until, halves, west, east, south, north };
}

/**
 * 輪ごとの {@link EdgeBlock}。海岸線をたくさんの島と比べるとき、毎回全部を見ないため。
 * 書き換えると古くなるので、配列を凍結する。
 */
const edgeBlocks = new WeakMap<GeoRing, EdgeBlock>();

function edgeBlocksOf(cells: GeoRing): EdgeBlock {
  let root = edgeBlocks.get(cells);
  if (root === undefined) {
    Object.freeze(cells);
    root = edgeBlock(cells, 0, cells.length);
    edgeBlocks.set(cells, root);
  }
  return root;
}

/** 外接矩形が `box` に重なるか接する辺の番号を、順に `visit` に渡す。真が返ったら止める。 */
function anyEdgeNear(cells: GeoRing, box: CellBox, visit: (index: number) => boolean): boolean {
  const scan = (from: number, until: number): boolean => {
    for (let i = from; i < until; i += 1) if (cellBoxesTouch(edgeBox(cells, i), box) && visit(i)) return true;
    return false;
  };
  const search = (block: EdgeBlock): boolean => {
    if (!cellBoxesTouch(block, box)) return false;
    return block.halves === undefined ? scan(block.from, block.until) : search(block.halves[0]) || search(block.halves[1]);
  };
  return cells.length <= MIN_BLOCK_EDGES ? scan(0, cells.length) : search(edgeBlocksOf(cells));
}

/**
 * 点の上を通るか、点から東へ引いた線と交わりうる辺の番号。辺が少なければ undefined（全部を
 * 調べる）。
 */
function edgesEastOf(cells: GeoRing, { lon, lat }: WorldCoordinate): readonly number[] | undefined {
  if (cells.length <= MIN_BLOCK_EDGES) return undefined;
  const found: number[] = [];
  anyEdgeNear(cells, { west: lon, east: Infinity, south: lat, north: lat }, (i) => {
    found.push(i);
    return false;
  });
  return found;
}

/**
 * 外接矩形が重なるか接する、`a` と `b` の辺の組を `visit` に渡す。真が返ったら止める。
 * 順は決まっていない。
 */
function anyEdgePair(a: CellRing, b: CellRing, visit: (i: number, j: number) => boolean): boolean {
  if (a.box === undefined || b.box === undefined || !cellBoxesTouch(a.box, b.box)) return false;
  const swap = a.cells.length > b.cells.length;
  const [short, long] = swap ? [b, a] : [a, b];
  for (let i = 0; i < short.cells.length; i += 1) {
    if (anyEdgeNear(long.cells, edgeBox(short.cells, i), (j) => (swap ? visit(j, i) : visit(i, j)))) return true;
  }
  return false;
}

interface Passage {
  /** どれかの辺と交わる。このとき `inside` と `outside` は調べない。 */
  readonly crosses: boolean;
  /** 境界の一部が、ポリゴンの領域の内側を通る。 */
  readonly inside: boolean;
  /** 境界の一部が、ポリゴンの外側（穴の中を含む）を通る。 */
  readonly outside: boolean;
}

/** 1 本の辺上で接する点と重なる区間。位置は、始点から長いほうの軸に沿って測った目盛りで表す。 */
interface EdgeContacts {
  readonly points: { readonly along: number; readonly point: WorldCoordinate }[];
  readonly runs: { readonly from: number; readonly to: number }[];
}

/**
 * `ring` の境界が、`polygon` の内側と外側を通るかを調べる。`stopAt` を渡すと、その側が
 * 1 つ見つかった所で止める。もう片方の答えは途中のものになる。
 */
function passageThrough(
  ring: CellRing,
  polygon: CellPolygon,
  stopAt?: typeof POINT_LOCATION.Inside | typeof POINT_LOCATION.Outside,
): Passage {
  const { cells } = ring;
  const contacts = new Map<number, EdgeContacts>();
  for (const other of polygon) {
    const crosses = anyEdgePair(ring, other, (i, j) => {
      const h1 = cells[i]!;
      const h2 = cells[(i + 1) % cells.length]!;
      const o1 = other.cells[j]!;
      const o2 = other.cells[(j + 1) % other.cells.length]!;
      const { relation, point } = segmentRelation(h1, h2, o1, o2);
      if (relation === SEGMENT_RELATION.Proper) return true;
      if (relation === SEGMENT_RELATION.Disjoint) return false;
      let found = contacts.get(i);
      if (found === undefined) {
        found = { points: [], runs: [] };
        contacts.set(i, found);
      }
      if (relation === SEGMENT_RELATION.Collinear) {
        const ends = [h1, h2, o1, o2]
          .filter((p) => isBetween(p, h1, h2) && isBetween(p, o1, o2))
          .map((p) => ({ along: distanceAlong(h1, h2, p), point: p }));
        found.points.push(...ends);
        const positions = ends.map(({ along }) => along);
        found.runs.push({ from: Math.min(...positions), to: Math.max(...positions) });
      } else if (point !== undefined) {
        found.points.push({ along: distanceAlong(h1, h2, point), point });
      }
      return false;
    });
    if (crosses) return { crosses: true, inside: false, outside: false };
  }

  const polygonCells = polygon.map((other) => other.cells);
  const seen = { inside: false, outside: false };
  // 今の区間がどちら側か。境界の上から始まる区間は undefined にし、中点で調べる。
  let side: PointLocation | undefined;
  const enter = (point: WorldCoordinate): boolean => {
    side = pointInCells(point, polygonCells, edgesEastOf);
    if (side === POINT_LOCATION.Inside) seen.inside = true;
    if (side === POINT_LOCATION.Outside) seen.outside = true;
    return side === stopAt;
  };
  if (contacts.size === 0) {
    // 接点が無ければ、境界の全部が始点と同じ側にある。
    if (cells.length > 0) enter(cells[0]!);
    return { crosses: false, ...seen };
  }
  for (let i = 0; i < cells.length; i += 1) {
    const h1 = cells[i]!;
    const h2 = cells[(i + 1) % cells.length]!;
    const contact = contacts.get(i);
    if (contact === undefined) {
      // この辺は相手の境界に触れない。始点も境界上に無いため、始点と同じ側がそのまま続く。
      if (side === undefined && enter(h1)) return { crosses: false, ...seen };
      continue;
    }
    const points = contact.points.sort((p, q) => p.along - q.along);
    const runs = contact.runs.sort((p, q) => p.from - q.from);
    if (points[0]!.along > 0 && side === undefined && enter(h1)) return { crosses: false, ...seen };
    const length = distanceAlong(h1, h2, h2);
    let nextRun = 0;
    let coveredTo = -1;
    for (let k = 0; k < points.length; k += 1) {
      const from = points[k]!;
      const to = points[k + 1] ?? { along: length, point: h2 };
      side = undefined;
      if (to.along === from.along) continue;
      for (; nextRun < runs.length && runs[nextRun]!.from <= from.along; nextRun += 1) {
        coveredTo = Math.max(coveredTo, runs[nextRun]!.to);
      }
      if (coveredTo >= to.along) continue; // 相手の辺と重なっている区間である。
      if (enter(midpoint(from.point, to.point))) return { crosses: false, ...seen };
    }
  }
  return { crosses: false, ...seen };
}

/** 辺 [a,b] の始点から、辺の上の点 `p` までの距離（長いほうの軸の目盛り）。 */
function distanceAlong(a: WorldCoordinate, b: WorldCoordinate, p: WorldCoordinate): number {
  return Math.abs(b.lon - a.lon) >= Math.abs(b.lat - a.lat) ? Math.abs(p.lon - a.lon) : Math.abs(p.lat - a.lat);
}

function isBetween(p: WorldCoordinate, a: WorldCoordinate, b: WorldCoordinate): boolean {
  return (
    p.lon >= Math.min(a.lon, b.lon) &&
    p.lon <= Math.max(a.lon, b.lon) &&
    p.lat >= Math.min(a.lat, b.lat) &&
    p.lat <= Math.max(a.lat, b.lat)
  );
}

/** 2 点の中点。整数の半分なので、倍精度で正しく表せる。 */
function midpoint(p: WorldCoordinate, q: WorldCoordinate): WorldCoordinate {
  return { lon: (p.lon + q.lon) / 2, lat: (p.lat + q.lat) / 2 };
}

export const RING_CONTAINMENT = {
  /** 収まっている。境界での接触と同一の形状を含む。 */
  Within: 'within',
  /** 境界同士が交差する。 */
  Crosses: 'crosses',
  /** 交差はしないが、外側を通る箇所がある。全体が外側にある場合を含む。 */
  Outside: 'outside',
} as const;

export type RingContainment = (typeof RING_CONTAINMENT)[keyof typeof RING_CONTAINMENT];

/** `inner` が `outer` の中に収まるかを返す。 */
export function ringContainment(outer: CellRing, inner: CellRing): RingContainment {
  const passage = passageThrough(inner, [outer], POINT_LOCATION.Outside);
  if (passage.crosses) return RING_CONTAINMENT.Crosses;
  return passage.outside ? RING_CONTAINMENT.Outside : RING_CONTAINMENT.Within;
}

/**
 * `inner` の境界が、`outer` の外側をまったく通らないか。一直線の輪や、外周の上に乗る輪でも
 * 真になる。取り除いてよいつぶれた穴と、外へはみ出した穴を見分けるのに使う。
 */
export function ringLiesWithinRing(outer: GeoRing, inner: GeoRing): boolean {
  if (outer.length < 3) return false;
  return ringContainment(toCellRing(outer), toCellRing(inner)) === RING_CONTAINMENT.Within;
}

/**
 * `inner` が `outer` の内側にあるか。`inner` の境界が外側を通らず、内側に面積を持つこと。
 * 境界の上に乗るだけの輪と、同じ形の輪は偽。
 *
 * 先頭の頂点や重心では決めない。先頭の頂点は相手の境界の上にあることが多く、へこんだ輪の重心は
 * 輪の外に出ることがある。
 */
export function ringStrictlyContains(outer: GeoRing, inner: GeoRing): boolean {
  return cellRingStrictlyContains(toCellRing(outer), toCellRing(inner));
}

/** {@link ringStrictlyContains} の、格子の整数の輪を受け取る形。 */
export function cellRingStrictlyContains(outer: CellRing, inner: CellRing): boolean {
  if (inner.cells.length < 3 || outer.cells.length < 3) return false;
  const passage = passageThrough(inner, [outer]);
  return !passage.crosses && !passage.outside && passage.inside;
}

/**
 * 輪ごとの親の番号を決める（無ければ undefined）。親は、種類（外周・穴）が違い、その輪を収める
 * 輪のうち最小のもの。収まるかの判定は `contains` で渡す。
 */
export function parentsByContainment(
  rings: readonly { readonly isOuter: boolean; readonly size: number }[],
  contains: (outer: number, inner: number) => boolean,
): (number | undefined)[] {
  return rings.map((ring, i) => {
    let best: number | undefined;
    rings.forEach((candidate, k) => {
      if (candidate.isOuter === ring.isOuter) return;
      if (best !== undefined && candidate.size >= rings[best]!.size) return;
      if (contains(k, i)) best = k;
    });
    return best;
  });
}

/**
 * 2 つの面の土地が重なるか。辺や角で接するだけや、相手の穴をちょうど埋める形は、重ならない。
 * 輪どうしを比べるときは、穴の無い面として渡す。
 *
 * 重なるのは、片方の外周がもう片方の土地の中を通るか、2 つの外周が同じ形のとき。同じ形かは、
 * 共有する辺の内側が同じ側かで見る（{@link sharesEdgeOnSameSide}）。
 *
 * 外周は自分と交わらず、穴は外周の内側にあること。穴が外周と辺を共有する面では、相手の外周がその
 * 辺を横切るだけでも、重なるとする。
 */
export function landsOverlap(a: CellPolygon, b: CellPolygon): boolean {
  const outerA = a[0];
  const outerB = b[0];
  if (outerA === undefined || outerB === undefined) return false;
  return outlineEntersLand(outerA, b) || outlineEntersLand(outerB, a) || sharesEdgeOnSameSide(outerA, outerB);
}

function outlineEntersLand(outline: CellRing, land: CellPolygon): boolean {
  const passage = passageThrough(outline, land, POINT_LOCATION.Inside);
  return passage.crosses || passage.inside;
}

/** 2 つの輪が境界を共有し、内側が同じ側にあるか。隣り合う面は、内側が反対の側なので偽。 */
export function sharesEdgeOnSameSide(a: CellRing, b: CellRing): boolean {
  // 反時計回り（+1）なら辺の左が内側、時計回り（-1）なら右が内側。全部の頂点を見るので、
  // 重なる辺が見つかってから求める。
  let sides: readonly [number, number] | undefined;
  return anyEdgePair(a, b, (i, j) => {
    const a1 = a.cells[i]!;
    const a2 = a.cells[(i + 1) % a.cells.length]!;
    const b1 = b.cells[j]!;
    const b2 = b.cells[(j + 1) % b.cells.length]!;
    if (segmentRelation(a1, a2, b1, b2).relation !== SEGMENT_RELATION.Collinear) return false;
    // 2 本の辺は平行である。内積の符号から、共有線上で同じ向き（+）か逆向き（-）かが分かる。
    const sameDirection = (a2.lon - a1.lon) * (b2.lon - b1.lon) + (a2.lat - a1.lat) * (b2.lat - b1.lat) >= 0 ? 1 : -1;
    sides ??= [windingOf(a), windingOf(b)];
    return sides[0] !== 0 && sides[0] === sides[1] * sameDirection;
  });
}

/**
 * 輪の向き。1 は反時計回り、-1 は時計回り、0 は面積なし。
 *
 * 細長い輪では、面積が丸め誤差に埋もれる。誤差より大きいときだけ倍精度の答えを使い、
 * そうでなければ BigInt で計算し直す。
 */
function windingOf({ cells }: CellRing): number {
  const origin = cells[0];
  if (origin === undefined) return 0;
  const local = cells.map(({ lon, lat }) => ({ lon: lon - origin.lon, lat: lat - origin.lat }));
  const approx = planarRingSignedAreaX2(local);
  const size = local.reduce((max, { lon, lat }) => Math.max(max, Math.abs(lon), Math.abs(lat)), 0);
  // 積は 2n 個で、どれも size² 以下。だから丸め誤差は 4n²·size²·ε を超えない。
  if (Math.abs(approx) > 8 * cells.length ** 2 * size ** 2 * Number.EPSILON) return Math.sign(approx);
  const exact = cellRingSignedAreaX2(local);
  return exact > 0n ? 1 : exact < 0n ? -1 : 0;
}
