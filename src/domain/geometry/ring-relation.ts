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
// 座標の格子に載っていない座標（手で書き換えたファイルなどの頂点）は、集合演算の入口（./quantize）と同様に格子へ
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

// --- 2 つのリングの辺の組 ---------------------------------------------------

/** 連続する辺（始点が `from` 以上 `until` 未満）をまとめた外接矩形。辺が多ければ、前半と後半に分けて持つ。 */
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
 * 頂点の配列ごとの {@link EdgeBlock}。海岸線を多くの島と比べるとき、島ごとに海岸の全部を見ずに済ませる（B819）。配列が
 * 使われなくなれば一緒に捨てる。覚えた後に書き替えると古い答えになるので、配列を凍らせて、書き替えを例外にする。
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

/** 外接矩形が `box` に重なるか接する辺の番号を、小さい順に `visit` に渡す。`visit` が真を返したら打ち切り、真を返す。 */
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

/** 点の上を通るか、点から東への半直線と交わりうる辺の番号。辺の少ないリングでは undefined（全部の辺を見る）。 */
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
 * 外接矩形が重なるか接する辺の組（`a` の辺と `b` の辺）を列挙し、それぞれの辺のインデックスを
 * `visit` に渡す。`visit` が真を返した時点で走査を打ち切り、真を返す。
 * 外接矩形が離れた辺同士は点を共有しないため、スキップしても結果は変わらない。
 * 渡す順は決めない（頂点の少ないリングの辺の順になる）。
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
  // 向きを求めるには全部の頂点を見るので、重なる辺が見つかってから求める。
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
