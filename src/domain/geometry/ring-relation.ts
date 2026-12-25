// 2 つの輪（多角形）の位置の関係を、保存の格子の整数で厳密に判定する。集合演算の結果の検査（./invariants）、
// 輪の入れ子の検査（../ring-hierarchy）、入れ子の組み立て（../promotion/direct-domain・../geo/seam）が
// この 1 本を使う（開発ガイド §5.44）。
//
// 度の値で比べない理由: 座標は格子の倍数を倍精度の数で持つので、斜めの辺の途中に格子の上でちょうど乗る点も、
// 度の値では辺からわずかに外れる。接するだけの形が、座標しだいで交差・内側・外側と読まれる（B636・B637）。
// 格子の整数で比べると、頂点も、接点どうしの中点（整数の半分）も倍精度で正確に表せるので、許容の幅が要らない。
// 目盛りより細い重なりやはみ出しも、そのまま重なり・はみ出しと答える。
//
// 格子に載っていない座標（古いファイルの頂点）は、格子へ丸めた形で判定する。集合演算の入口（./quantize）と同じ。
//
// 判定の考え方: 輪の縁を、相手の縁との接点で区間に割る。交差（Proper）が無ければ、1 つの区間は丸ごと相手の
// 内側・外側・縁の上のどれかにある。だから区間ごとに 1 点を調べれば足り、接点の無い辺は前の辺と同じ側にある。
// 頂点の内外と交差だけでは、相手の縁の上の 2 点を結ぶ辺が内側や外側を通る形を見落とす（B613・B614・B635）。
//
// 純粋（入力を書き換えない）。

import type { WorldCoordinate } from '../coordinate';
import { planarRingSignedAreaX2 } from '../geo/planar-area';
import { pointInCells, POINT_LOCATION, segmentRelation, SEGMENT_RELATION, type PointLocation } from './predicates';
import { toCell } from './quantize';
import type { GeoPolygon, GeoRing } from './types';

/** 目盛りの整数の範囲。 */
export interface CellBox {
  readonly west: number;
  readonly east: number;
  readonly south: number;
  readonly north: number;
}

/** 格子の整数に直した輪。度の輪（{@link GeoRing}）と取り違えないように包む。 */
export interface CellRing {
  /** 頂点。`lon`・`lat` は度ではなく目盛りの整数。 */
  readonly cells: GeoRing;
  /** 頂点の範囲。空の輪では undefined。 */
  readonly box: CellBox | undefined;
}

/** 格子の整数に直した多角形（0 番が外周、1 番からが穴）。 */
export type CellPolygon = readonly CellRing[];

export function toCellRing(ring: GeoRing): CellRing {
  return cellRingOf(ring.map(({ lon, lat }) => ({ lon: toCell(lon), lat: toCell(lat) })));
}

export function toCellPolygon(polygon: GeoPolygon): CellPolygon {
  return polygon.map(toCellRing);
}

/** 輪を経度の方向へ `cells` 目盛りずらす（整数なので丸めが入らない）。 */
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

/** 2 つの範囲が、縁で触れるだけの場合も含めて重なるか。 */
export function cellBoxesTouch(a: CellBox, b: CellBox): boolean {
  return a.west <= b.east && b.west <= a.east && a.south <= b.north && b.south <= a.north;
}

// --- 2 つの輪の辺の組 ----------------------------------------------------------

interface SweepEdge {
  readonly side: 0 | 1;
  readonly index: number;
  readonly min: number;
  readonly max: number;
  readonly crossMin: number;
  readonly crossMax: number;
}

/**
 * 範囲が触れ合う辺の組（`a` の辺と `b` の辺）を列挙し、`visit` に `a` の辺の番号と `b` の辺の番号を渡す。`visit` が真を
 * 返したらそこで止めて真を返す。範囲が離れた組は点を共有しないので、飛ばしても答えは変わらない。
 *
 * 先に、相手の輪の範囲に触れない辺を落とす（大きい輪と小さい穴の組が、大きい輪の頂点の数に比例する時間で済む）。
 * 残りを 1 つの軸の順に並べて掃く。軸は、辺の重なりの少ないほうを選ぶ（{@link ringSelfIntersects} の列挙と同じ）。
 */
function anyEdgePair(a: CellRing, b: CellRing, visit: (i: number, j: number) => boolean): boolean {
  if (a.box === undefined || b.box === undefined || !cellBoxesTouch(a.box, b.box)) return false;
  const near: { side: 0 | 1; index: number; box: CellBox }[] = [];
  let lonSum = 0;
  let latSum = 0;
  const collect = (side: 0 | 1, { cells }: CellRing, other: CellBox): void => {
    for (let index = 0; index < cells.length; index += 1) {
      const p = cells[index]!;
      const q = cells[(index + 1) % cells.length]!;
      const box: CellBox = {
        west: Math.min(p.lon, q.lon),
        east: Math.max(p.lon, q.lon),
        south: Math.min(p.lat, q.lat),
        north: Math.max(p.lat, q.lat),
      };
      if (!cellBoxesTouch(box, other)) continue;
      near.push({ side, index, box });
      lonSum += box.east - box.west;
      latSum += box.north - box.south;
    }
  };
  collect(0, a, b.box);
  collect(1, b, a.box);
  const lonSpan = Math.min(a.box.east, b.box.east) - Math.max(a.box.west, b.box.west);
  const latSpan = Math.min(a.box.north, b.box.north) - Math.max(a.box.south, b.box.south);
  const byLat = latSum * lonSpan < lonSum * latSpan;
  const edges = near.map(({ side, index, box }): SweepEdge =>
    byLat
      ? { side, index, min: box.south, max: box.north, crossMin: box.west, crossMax: box.east }
      : { side, index, min: box.west, max: box.east, crossMin: box.south, crossMax: box.north },
  );
  edges.sort((x, y) => x.min - y.min);
  for (let x = 0; x < edges.length; x += 1) {
    const ex = edges[x]!;
    for (let y = x + 1; y < edges.length; y += 1) {
      const ey = edges[y]!;
      if (ey.min > ex.max) break;
      if (ey.side === ex.side || ey.crossMin > ex.crossMax || ey.crossMax < ex.crossMin) continue;
      if (ex.side === 0 ? visit(ex.index, ey.index) : visit(ey.index, ex.index)) return true;
    }
  }
  return false;
}

// --- 輪の縁が多角形のどこを通るか -----------------------------------------------

interface Passage {
  /** 縁がどれかの辺と交差する（Proper）。このとき `inside`・`outside` は調べない。 */
  readonly crosses: boolean;
  /** 縁のどこかが、多角形の土地の内側を通る。 */
  readonly inside: boolean;
  /** 縁のどこかが、多角形の外（穴の中を含む）を通る。 */
  readonly outside: boolean;
}

/** 1 本の辺の上の接点と、相手の辺と重なっている区間。位置は、辺の始点から長いほうの軸で測った目盛りの数。 */
interface EdgeContacts {
  readonly points: { readonly along: number; readonly point: WorldCoordinate }[];
  readonly runs: { readonly from: number; readonly to: number }[];
}

/**
 * `ring` の縁が `polygon` の内側・外側を通るか。`stopAt` を渡すと、その側を通る区間を 1 つ見つけた所で止める
 * （もう片方の答えは途中までのものになる）。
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
  // いまの区間がある側。縁の上から始まる区間では undefined に戻し、区間の中点で調べ直す。
  let side: PointLocation | undefined;
  const enter = (point: WorldCoordinate): boolean => {
    side = pointInCells(point, polygonCells);
    if (side === POINT_LOCATION.Inside) seen.inside = true;
    if (side === POINT_LOCATION.Outside) seen.outside = true;
    return side === stopAt;
  };
  for (let i = 0; i < cells.length; i += 1) {
    const h1 = cells[i]!;
    const h2 = cells[(i + 1) % cells.length]!;
    const contact = contacts.get(i);
    if (contact === undefined) {
      // この辺は相手の縁に触れない。始点も縁の上に無いので、始点の側がそのまま続く。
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
      if (coveredTo >= to.along) continue; // 相手の辺をなぞっている。
      if (enter(midpoint(from.point, to.point))) return { crosses: false, ...seen };
    }
  }
  return { crosses: false, ...seen };
}

/** 辺 [a,b] の始点から `p` までの、長いほうの軸で測った目盛りの数。`p` は辺の上にあること。 */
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

/** 2 つの格子の点の中点。整数の半分なので、倍精度で正確に表せる。 */
function midpoint(p: WorldCoordinate, q: WorldCoordinate): WorldCoordinate {
  return { lon: (p.lon + q.lon) / 2, lat: (p.lat + q.lat) / 2 };
}

// --- 輪が輪に収まるか ----------------------------------------------------------

export const RING_CONTAINMENT = {
  /** 収まっている（縁の接触と、同じ形を含む）。 */
  Within: 'within',
  /** 縁どうしが交差する。 */
  Crosses: 'crosses',
  /** 交差はしないが、外を通る所がある（丸ごと外にある場合を含む）。 */
  Outside: 'outside',
} as const;

export type RingContainment = (typeof RING_CONTAINMENT)[keyof typeof RING_CONTAINMENT];

/** `inner` が `outer` の中に収まるか。 */
export function ringContainment(outer: CellRing, inner: CellRing): RingContainment {
  const passage = passageThrough(inner, [outer], POINT_LOCATION.Outside);
  if (passage.crosses) return RING_CONTAINMENT.Crosses;
  return passage.outside ? RING_CONTAINMENT.Outside : RING_CONTAINMENT.Within;
}

/**
 * True iff no part of `inner`'s boundary runs strictly outside `outer`. A ring with
 * no interior at all (collinear, or lying along the outer boundary) still counts as
 * lying within. The boolean-op exit uses this to tell an area-less hole inside its
 * outer ring (safe to drop, B409) from a stray hole outside it (a defect to report,
 * not to drop).
 */
export function ringLiesWithinRing(outer: GeoRing, inner: GeoRing): boolean {
  if (outer.length < 3) return false;
  return ringContainment(toCellRing(outer), toCellRing(inner)) === RING_CONTAINMENT.Within;
}

/**
 * True iff `inner` lies strictly inside `outer` — i.e. `inner` has real interior
 * inside `outer` and no part of `inner`'s boundary runs outside `outer`. Both rings
 * are implicitly closed (last → first edge included).
 *
 * 集合演算の結果の穴と外周の検査と、分割・結合・直轄領の輪の入れ子の組み立て（U26）が使う。外周の縁の上に
 * 丸ごと載る輪（つぶれた輪と、`outer` と同じ形の輪）は、内側を持たないので収まっていないと答える。
 *
 * 先頭の頂点 1 つや重心では判定しない。先頭の頂点は相手の縁の上に乗ることが多く（B109）、凹んだ輪の重心は輪の外に
 * 出ることがある。
 */
export function ringStrictlyContains(outer: GeoRing, inner: GeoRing): boolean {
  return cellRingStrictlyContains(toCellRing(outer), toCellRing(inner));
}

/** {@link ringStrictlyContains} の、格子の整数に直した輪で受ける形。 */
export function cellRingStrictlyContains(outer: CellRing, inner: CellRing): boolean {
  if (inner.cells.length < 3 || outer.cells.length < 3) return false;
  const passage = passageThrough(inner, [outer]);
  return !passage.crosses && !passage.outside && passage.inside;
}

// --- 土地が重なるか ------------------------------------------------------------

/**
 * 2 つの多角形の土地（外周の中で、穴の外）が重なるか。縁の接触（辺・角の共有、相手の穴をちょうど埋める形）は重なりに
 * 数えない（FR-26）。輪どうしの重なりは、穴の無い多角形として渡す。
 *
 * 重なるなら、片方の外周のどこかがもう片方の土地の内側を通るか、2 つの外周が同じ形である。外周が内側を通る箇所は、
 * 相手の外周や穴の縁との交差か、内側を通る区間に現れる。相手の穴の中にある飛び地の外周は、相手の外を通るだけである。
 * 外周が同じ形のときは、共有する辺で内側が同じ側に来る（{@link sharesEdgeOnSameSide}）。
 *
 * 外周は交差の無い輪、穴は外周の中の輪であること（呼ぶ側が先に確かめる）。穴が外周と辺を共有する多角形では、相手の
 * 外周がその辺を横切るだけでも重なりと答える（穴の縁との交差を、土地へ入ったと読むため）。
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

/**
 * True iff two rings share a positive-length boundary run AND keep their interiors
 * on the SAME geometric side of that shared line — the signature of a coincident
 * pair (e.g. an identical duplicate piece or hole), whose boundaries never enter
 * each other's interior. A legal edge-adjacent touch (two pieces sharing a border)
 * is NOT flagged: there the interiors sit on OPPOSITE sides of the shared edge.
 */
export function sharesEdgeOnSameSide(a: CellRing, b: CellRing): boolean {
  // Interior on the LEFT of each directed edge for CCW winding (+1), on the RIGHT for
  // CW (-1). A zero-area ring has no interior side.
  const sideA = windingOf(a);
  const sideB = windingOf(b);
  if (sideA === 0 || sideB === 0) return false;
  return anyEdgePair(a, b, (i, j) => {
    const a1 = a.cells[i]!;
    const a2 = a.cells[(i + 1) % a.cells.length]!;
    const b1 = b.cells[j]!;
    const b2 = b.cells[(j + 1) % b.cells.length]!;
    if (segmentRelation(a1, a2, b1, b2).relation !== SEGMENT_RELATION.Collinear) return false;
    // The two edges are parallel: the sign of the dot product tells whether they run
    // the same way (+) or opposite ways (-) along the shared line.
    const sameDirection = (a2.lon - a1.lon) * (b2.lon - b1.lon) + (a2.lat - a1.lat) * (b2.lat - b1.lat) >= 0 ? 1 : -1;
    return sideA === sideB * sameDirection;
  });
}

/**
 * 輪の向き（1 は反時計回り、-1 は時計回り、0 は面積なし）。先頭の頂点を原点にして測る。
 *
 * 目盛りの整数の積は倍精度で正確に表せる 2^53 を超えることがあり、細長い輪では面積が丸めに埋もれて 0 や逆の符号になる。
 * 倍精度の答えが丸めの誤差の上限より大きいときだけ採り、それ以外は BigInt で計算し直す。
 */
function windingOf({ cells }: CellRing): number {
  const origin = cells[0];
  if (origin === undefined) return 0;
  const local = cells.map(({ lon, lat }) => ({ lon: lon - origin.lon, lat: lat - origin.lat }));
  const approx = planarRingSignedAreaX2(local);
  const size = local.reduce((max, { lon, lat }) => Math.max(max, Math.abs(lon), Math.abs(lat)), 0);
  // 積は 2n 個で、どれも size² 以下。足し算の途中の値は 2n·size² 以下なので、誤差は 4n²·size²·ε を超えない。
  if (Math.abs(approx) > 8 * cells.length ** 2 * size ** 2 * Number.EPSILON) return Math.sign(approx);
  let exact = 0n;
  for (let i = 0; i < local.length; i += 1) {
    const p = local[i]!;
    const q = local[(i + 1) % local.length]!;
    exact += BigInt(p.lon) * BigInt(q.lat) - BigInt(q.lon) * BigInt(p.lat);
  }
  return exact > 0n ? 1 : exact < 0n ? -1 : 0;
}
