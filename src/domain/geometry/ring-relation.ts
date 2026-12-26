// 2 つのリング（ポリゴン）の位置関係を、保存用の座標の格子の整数で厳密に判定する。
// 集合演算の結果検査（./invariants）、リングの入れ子検査（../ring-hierarchy）、
// 入れ子の組み立て（../promotion/direct-domain、../geo/seam）はすべてこのモジュールを使う
// （開発ガイド §5.44）。
//
// 度の値で比較しない理由: 座標は格子の倍数を倍精度浮動小数点数で保持するため、
// 斜めの辺上で格子上に乗っているはずの点も、度の値ではわずかに辺から外れる。
// その結果、接しているだけの形状が座標次第で交差・内側・外側のいずれにも判定されてしまう（B636、
// B637）。座標の格子の整数で比較すれば、頂点も接点同士の中点（整数の半分）も倍精度で正確に
// 表現できるため、許容幅が不要になる。1 セルより細い重なりやはみ出しも、そのまま重なり・はみ
// 出しとして判定する。
//
// 座標の格子に載っていない座標（古いファイルの頂点）は、集合演算の入口（./quantize）と同様に格子へ
// 丸めて判定する。
//
// 判定方法: リングの境界を相手の境界との接点で区間に分割する。
// 交差（Proper）が無ければ、1 つの区間は丸ごと相手の内側・外側・境界上のいずれかに収まる。
// そのため区間ごとに 1 点を調べればよく、接点の無い辺は前の辺と同じ側にある。
// 頂点の内外判定と交差判定だけでは、相手の境界上の 2 点を結ぶ辺が内側や外側を通る形を見落とす
// （B613、B614、B635）。
//
// 純粋関数で構成され、入力は変更しない。

import type { WorldCoordinate } from '../coordinate';
import { planarRingSignedAreaX2 } from '../geo/planar-area';
import { pointInCells, pointInPolygon, orientationSign, POINT_LOCATION, segmentRelation, SEGMENT_RELATION, type PointLocation } from './predicates';
import { toCell } from './quantize';
import type { GeoPolygon, GeoRing } from './types';

/** 座標の格子の整数で表した範囲。 */
export interface CellBox {
  readonly west: number;
  readonly east: number;
  readonly south: number;
  readonly north: number;
}

/**
 * 座標の格子の整数に変換したリング。度単位のリング（{@link GeoRing}）と取り違えないよう型を
 * 分けている。
 */
export interface CellRing {
  /** 頂点配列。`lon` と `lat` は度ではなく座標の格子の整数である。 */
  readonly cells: GeoRing;
  /** 頂点の外接矩形。空のリングでは undefined になる。 */
  readonly box: CellBox | undefined;
}

/** 座標の格子の整数に変換したポリゴン。インデックス 0 が外周、1 以降が穴である。 */
export type CellPolygon = readonly CellRing[];

export function toCellRing(ring: GeoRing): CellRing {
  return cellRingOf(ring.map(({ lon, lat }) => ({ lon: toCell(lon), lat: toCell(lat) })));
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

// --- 2 つのリングの辺の組 ---------------------------------------------------

interface SweepEdge {
  readonly side: 0 | 1;
  readonly index: number;
  readonly min: number;
  readonly max: number;
  readonly crossMin: number;
  readonly crossMax: number;
}

/**
 * 外接矩形が重なるか接する辺の組（`a` の辺と `b` の辺）を列挙し、それぞれの辺のインデックスを
 * `visit` に渡す。`visit` が真を返した時点で走査を打ち切り、真を返す。
 * 外接矩形が離れた辺同士は点を共有しないため、スキップしても結果は変わらない。
 *
 * まず相手のリングの外接矩形に触れない辺を除外する。これにより、大きなリングと小さな穴の組でも
 * 大きなリングの頂点数に比例する時間で処理できる。残った辺を 1 つの軸の順に並べて走査する。
 * 軸は {@link ringSelfIntersects} と同様に、辺の重なりが少ないほうを選ぶ。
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

// --- リングの境界がポリゴンのどこを通るか -----------------------------------

interface Passage {
  /** 境界がいずれかの辺と交差する（Proper）。このとき `inside` と `outside` は調べない。 */
  readonly crosses: boolean;
  /** 境界の一部が、ポリゴンの領域の内側を通る。 */
  readonly inside: boolean;
  /** 境界の一部が、ポリゴンの外側（穴の中を含む）を通る。 */
  readonly outside: boolean;
}

/**
 * 1 本の辺上の接点と、相手の辺と重なる区間。位置は辺の始点から長いほうの軸に沿って測ったセル数で
 * 表す。
 */
interface EdgeContacts {
  readonly points: { readonly along: number; readonly point: WorldCoordinate }[];
  readonly runs: { readonly from: number; readonly to: number }[];
}

/**
 * `ring` の境界が `polygon` の内側・外側を通るかを調べる。
 * `stopAt` を指定すると、その側を通る区間を 1 つ見つけた時点で打ち切る。
 * その場合、もう一方のフラグは途中までの結果になる。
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
  // 現在の区間が位置する側。境界上から始まる区間では undefined に戻し、区間の中点で判定し直す。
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

/**
 * 辺 [a,b] の始点から `p` までの距離を、長いほうの軸に沿ってセル数で返す。
 * `p` は辺上にあることを前提とする。
 */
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

/** 座標の格子上の 2 点の中点を返す。整数の半分になるため倍精度浮動小数点で正確に表現できる。 */
function midpoint(p: WorldCoordinate, q: WorldCoordinate): WorldCoordinate {
  return { lon: (p.lon + q.lon) / 2, lat: (p.lat + q.lat) / 2 };
}

// --- リングがリングに収まるか -----------------------------------------------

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
 * `inner` の境界が `outer` の外側をまったく通らない場合に真を返す。
 * 一直線になったリングや外周上に乗るリングのように内部面積を持たないリングも、
 * 収まっているとみなす。集合演算の出力検査では、外周の内側にある面積 0 の穴（安全に削除できる、
 * B409）と、外周の外にはみ出した不正な穴（削除せず不具合として報告すべき）を区別するために使う。
 */
export function ringLiesWithinRing(outer: GeoRing, inner: GeoRing): boolean {
  if (outer.length < 3) return false;
  return ringContainment(toCellRing(outer), toCellRing(inner)) === RING_CONTAINMENT.Within;
}

/**
 * `inner` が `outer` の真に内側に収まる場合に真を返す。すなわち、`inner` が `outer` の内側に
 * 面積のある内部を持ち、かつ `inner` の境界が `outer` の外側を通らない。
 * 両方のリングは暗黙的に閉じたもの（末尾から先頭への辺を含む）として扱う。
 *
 * 集合演算の結果における穴と外周の検査や、分割・合体（結合）・直轄領のリングの入れ子構築（U26）で
 * 使う。外周の境界上に丸ごと乗るリング（つぶれたリングや `outer` と同じ形のリング）は内部を
 * 持たないため、収まっていないと判定する。
 *
 * 先頭頂点 1 点や重心では判定しない。先頭頂点は相手の境界上に乗ることが多く（B109）、
 * 凹んだリングの重心はリングの外に出ることがある。
 */
export function ringStrictlyContains(outer: GeoRing, inner: GeoRing): boolean {
  return cellRingStrictlyContains(toCellRing(outer), toCellRing(inner));
}

/** {@link ringStrictlyContains} の引数に、座標の格子の整数へ変換したリングを受け取る版。 */
export function cellRingStrictlyContains(outer: CellRing, inner: CellRing): boolean {
  if (inner.cells.length < 3 || outer.cells.length < 3) return false;
  const passage = passageThrough(inner, [outer]);
  return !passage.crosses && !passage.outside && passage.inside;
}

// --- 領域が重なるか ---------------------------------------------------------

/**
 * 2 つのポリゴンの領域（外周の内側かつ穴の外側）が重なるかを返す。
 * 辺や角の共有、相手の穴をちょうど埋める形などの境界での接触は重なりに含めない（FR-26）。
 * リング同士の重なりを調べる場合は、穴の無いポリゴンとして渡す。
 *
 * 重なる場合、片方の外周の一部がもう片方の領域の内側を通るか、2 つの外周が同じ形である。
 * 外周が内側を通る箇所は、相手の外周や穴の境界との交差か、内側を通る区間として現れる。
 * 相手の穴の中にある飛び地の外周は相手の外側を通るだけなので、重ならない。
 * 外周が同じ形のときは、共有する辺に対して内側が同じ側に来る（{@link sharesEdgeOnSameSide}）。
 *
 * 外周は自己交差の無いリング、穴は外周の内側にあるリングであることを呼び出し側が事前に確認する。
 * 穴が外周と辺を共有するポリゴンでは、相手の外周がその辺を横切るだけでも重なりと判定する。
 * 穴の境界との交差を、領域の内側へ入ったとみなすためである。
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
 * 2 つのリングが正の長さの境界区間を共有し、かつその共有線に対して内部が同じ側にある場合に真を
 * 返す。境界が互いの内部に入らない重複したポリゴン片や穴を検出する条件である。
 * 2 つの片が境界を共有して隣接する正当な接触では、内部が共有辺の反対側にあるため真にはならない。
 */
export function sharesEdgeOnSameSide(a: CellRing, b: CellRing): boolean {
  // 反時計回り（+1）では各有向辺の左側、時計回り（-1）では右側が内部になる。
  // 面積 0 のリングは内部側を持たない。
  const sideA = windingOf(a);
  const sideB = windingOf(b);
  if (sideA === 0 || sideB === 0) return false;
  return anyEdgePair(a, b, (i, j) => {
    const a1 = a.cells[i]!;
    const a2 = a.cells[(i + 1) % a.cells.length]!;
    const b1 = b.cells[j]!;
    const b2 = b.cells[(j + 1) % b.cells.length]!;
    if (segmentRelation(a1, a2, b1, b2).relation !== SEGMENT_RELATION.Collinear) return false;
    // 2 本の辺は平行である。内積の符号から、共有線上で同じ向き（+）か逆向き（-）かが分かる。
    const sameDirection = (a2.lon - a1.lon) * (b2.lon - b1.lon) + (a2.lat - a1.lat) * (b2.lat - b1.lat) >= 0 ? 1 : -1;
    return sideA === sideB * sameDirection;
  });
}

/**
 * リングの向きを返す。1 は反時計回り、-1 は時計回り、0 は面積なしである。
 * 先頭頂点を原点として計算する。
 *
 * 座標の格子の整数同士の積は倍精度浮動小数点で正確に表せる 2^53 を超えることがある。
 * 細長いリングでは面積が丸め誤差に埋もれて 0 や逆の符号になり得るため、倍精度の計算結果が丸め誤差の
 * 上限を超えるときだけ採用し、それ以外は BigInt で計算し直す。
 */
function windingOf({ cells }: CellRing): number {
  const origin = cells[0];
  if (origin === undefined) return 0;
  const local = cells.map(({ lon, lat }) => ({ lon: lon - origin.lon, lat: lat - origin.lat }));
  const approx = planarRingSignedAreaX2(local);
  const size = local.reduce((max, { lon, lat }) => Math.max(max, Math.abs(lon), Math.abs(lat)), 0);
  // 積は 2n 個あり、いずれも size² 以下である。加算の途中結果も 2n·size² 以下なので、
  // 丸め誤差は 4n²·size²·ε を超えない。
  if (Math.abs(approx) > 8 * cells.length ** 2 * size ** 2 * Number.EPSILON) return Math.sign(approx);
  let exact = 0n;
  for (let i = 0; i < local.length; i += 1) {
    const p = local[i]!;
    const q = local[(i + 1) % local.length]!;
    exact += BigInt(p.lon) * BigInt(q.lat) - BigInt(q.lon) * BigInt(p.lat);
  }
  return exact > 0n ? 1 : exact < 0n ? -1 : 0;
}

/**
 * 格子の整数で表した輪の自己交差を、交点の度座標を構成せず厳密な関係だけで確認する。
 * 正常な輪の証明用。隣り合う辺の端点共有だけを許す。
 */
export function cellOutlineIsSimple(ring: CellRing): boolean {
  const n = ring.cells.length;
  if (n < 3) return false;
  return !anyEdgePair(ring, ring, (i, j) => {
    if (i === j) return false;
    const relation = segmentRelation(
      ring.cells[i]!, ring.cells[(i + 1) % n]!,
      ring.cells[j]!, ring.cells[(j + 1) % n]!,
    ).relation;
    const adjacent = Math.abs(i - j) === 1 || Math.abs(i - j) === n - 1;
    return relation === SEGMENT_RELATION.Proper || relation === SEGMENT_RELATION.Collinear ||
      (!adjacent && relation === SEGMENT_RELATION.Endpoint);
  });
}

/** 単純外周の辞書順最小の頂点は凸である。その向きが読めない場合は証明を諦める。 */
function outlineWindingInDegrees(ring: GeoRing): number {
  let i = 0;
  for (let j = 1; j < ring.length; j += 1) {
    const p = ring[j]!, q = ring[i]!;
    if (p.lon < q.lon || (p.lon === q.lon && p.lat < q.lat)) i = j;
  }
  return -orientationSign(ring[(i + ring.length - 1) % ring.length]!, ring[i]!, ring[(i + 1) % ring.length]!);
}

/**
 * U06 と同じ格子へ丸めた、単純な外周2本についてだけ「正の積はない」と証明する。
 * 格子と度の双方で、交点・内外が変わる可能性が無い形を残す。部分的に同じ斜辺や T 字は
 * 従来の浮動小数点の積が格子以下の断片を返すことがあるため、ここでは省かない（B227）。
 *
 * 1. 接点が両方の完全に同じ端点か完全に同じ辺で、向きの符号も一致すること。
 *    共有辺の内側が同じ側なら重なり得るので、積に戻す（同一の面もここで残る）。
 * 2. 共有辺でない境界の各連続区間が相手の外側であること。境界を横切らないので、区間内の
 *    相手の境界に触れない1頂点で判定できる。両端が接点の弦は証明対象にしない。
 *
 * 2つの単純外周に正の共通部分があれば、外周の一部が相手の内部を通るか、境界を同じ側の
 * 内部とともに共有する。上記の双方を排除した場合だけ true。false は重なりの有無を決めず、
 * 必ず従来の積を呼ぶ。呼び手は度と格子の両方で自己交差のない外周であることを確認済みとする。
 */
export function proveSimpleOutlinesSeparated(a: CellRing, b: CellRing, rawA: GeoRing, rawB: GeoRing): boolean {
  if (rawA.length < 3 || rawB.length < 3 || rawA.length !== a.cells.length || rawB.length !== b.cells.length) {
    return false;
  }
  const same = (p: WorldCoordinate, q: WorldCoordinate): boolean => p.lon === q.lon && p.lat === q.lat;
  const windingA = windingOf(a), windingB = windingOf(b);
  if (windingA === 0 || windingB === 0 ||
    outlineWindingInDegrees(rawA) !== windingA || outlineWindingInDegrees(rawB) !== windingB) return false;

  const contactA = new Set<number>(), contactB = new Set<number>();
  const edgeA = new Set<number>(), edgeB = new Set<number>();
  const uncertain = anyEdgePair(a, b, (i, j) => {
    const ii = (i + 1) % a.cells.length, jj = (j + 1) % b.cells.length;
    const p = a.cells[i]!, q = a.cells[ii]!, x = b.cells[j]!, y = b.cells[jj]!;
    const pp = rawA[i]!, qq = rawA[ii]!, xx = rawB[j]!, yy = rawB[jj]!;
    const cell = segmentRelation(p, q, x, y).relation;
    const degree = segmentRelation(pp, qq, xx, yy).relation;
    if (cell !== degree || cell === SEGMENT_RELATION.Proper) return true;
    // 同じ端点で触れる辺の順序が丸めで逆転した場合にも証明しない。
    if (orientationSign(p, q, x) !== orientationSign(pp, qq, xx) ||
      orientationSign(p, q, y) !== orientationSign(pp, qq, yy) ||
      orientationSign(x, y, p) !== orientationSign(xx, yy, pp) ||
      orientationSign(x, y, q) !== orientationSign(xx, yy, qq)) return true;
    if (cell === SEGMENT_RELATION.Collinear) {
      const forward = same(pp, xx) && same(qq, yy), reverse = same(pp, yy) && same(qq, xx);
      if ((!forward && !reverse) || windingA === windingB * (forward ? 1 : -1)) return true;
      edgeA.add(i); edgeB.add(j);
      contactA.add(i); contactA.add(ii); contactB.add(j); contactB.add(jj);
      return false;
    }
    if (cell === SEGMENT_RELATION.Endpoint) {
      if (same(pp, xx)) { contactA.add(i); contactB.add(j); return false; }
      if (same(pp, yy)) { contactA.add(i); contactB.add(jj); return false; }
      if (same(qq, xx)) { contactA.add(ii); contactB.add(j); return false; }
      if (same(qq, yy)) { contactA.add(ii); contactB.add(jj); return false; }
      return true;
    }
    return false;
  });
  if (uncertain || contactA.size === 0 || contactB.size === 0) return false;
  return outlineRunsOutside(a, rawA, b, rawB, contactA, edgeA) &&
    outlineRunsOutside(b, rawB, a, rawA, contactB, edgeB);
}

/** 接点を通過するまでは境界の内外は変わらない。複数の辺からなる区間を1回だけ調べる。 */
function outlineRunsOutside(
  own: CellRing,
  raw: GeoRing,
  other: CellRing,
  rawOther: GeoRing,
  contacts: ReadonlySet<number>,
  sharedEdges: ReadonlySet<number>,
): boolean {
  let outsideKnown = false;
  for (let i = 0; i < own.cells.length; i += 1) {
    const j = (i + 1) % own.cells.length;
    if (sharedEdges.has(i)) { outsideKnown = false; continue; }
    if (contacts.has(i)) outsideKnown = false;
    if (outsideKnown) continue;
    if (contacts.has(i) && contacts.has(j)) return false;
    const probe = contacts.has(i) ? j : i;
    if (pointInCells(own.cells[probe]!, [other.cells]) !== POINT_LOCATION.Outside ||
      pointInPolygon(raw[probe]!, [rawOther]) !== POINT_LOCATION.Outside) return false;
    outsideKnown = true;
  }
  return true;
}
