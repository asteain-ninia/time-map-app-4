// B227: 読み込みでだけ使う保守的な前段。true は積が無いことを確かめた場合だけ。
// 計算に渡す座標・頂点や報告する断片を変更しない。不確かな場合は従来の U06 へ。
import type { WorldCoordinate } from '../coordinate';
import { isMultiPolygonValid } from '../geometry/invariants';
import { orientationSign, ringSelfIntersects } from '../geometry/predicates';
import { quantizeScalar, QUANTIZE_SCALE, toCell } from '../geometry/quantize';
import type { GeoMultiPolygon } from '../geometry/types';
import { multiPolygonBBox, type BBox } from './bbox';

interface GridPoint {
  readonly raw: WorldCoordinate;
  readonly cell: WorldCoordinate;
}
interface Side {
  readonly a: GridPoint;
  readonly b: GridPoint;
  readonly points: readonly GridPoint[];
}
interface Outline {
  readonly corners: readonly GridPoint[];
  readonly sides: readonly Side[];
  readonly supportSides: readonly Side[];
  readonly winding: number;
  readonly shape: GeoMultiPolygon;
  readonly holes: boolean;
  valid?: boolean;
}

const MAX_CORNERS = 12;
const MAX_CACHED_VERTICES = 250_000;
const MAX_PIECES = 64;
const MAX_HOLE_VERTICES = 4096;

function bounded(p: WorldCoordinate): boolean {
  return Number.isFinite(p.lon) && Number.isFinite(p.lat) && Math.abs(p.lon) <= 720 && Math.abs(p.lat) <= 90;
}
function onGrid(p: WorldCoordinate): boolean {
  return bounded(p) && quantizeScalar(p.lon) === p.lon && quantizeScalar(p.lat) === p.lat;
}
function gridPoint(raw: WorldCoordinate): GridPoint {
  return { raw, cell: { lon: toCell(raw.lon), lat: toCell(raw.lat) } };
}
function orient(a: GridPoint, b: GridPoint, c: GridPoint): number | undefined {
  const raw = orientationSign(a.raw, b.raw, c.raw);
  const cell = orientationSign(a.cell, b.cell, c.cell);
  return raw === cell ? raw : undefined;
}
function equal(a: GridPoint, b: GridPoint): boolean {
  return a.cell.lon === b.cell.lon && a.cell.lat === b.cell.lat;
}
function between(a: GridPoint, b: GridPoint, c: GridPoint): boolean {
  return b.cell.lon >= Math.min(a.cell.lon, c.cell.lon) && b.cell.lon <= Math.max(a.cell.lon, c.cell.lon) &&
    b.cell.lat >= Math.min(a.cell.lat, c.cell.lat) && b.cell.lat <= Math.max(a.cell.lat, c.cell.lat) &&
    !equal(a, b) && !equal(b, c);
}

/** 互いに隣り合わない辺の離れ方が、度と格子の両方で確実な場合だけ真。 */
function separateEdges(a: Side, b: Side, use: 'raw' | 'cell'): boolean {
  const p = a.a[use], q = a.b[use], r = b.a[use], s = b.b[use];
  if (Math.max(p.lon, q.lon) < Math.min(r.lon, s.lon) || Math.max(r.lon, s.lon) < Math.min(p.lon, q.lon) ||
      Math.max(p.lat, q.lat) < Math.min(r.lat, s.lat) || Math.max(r.lat, s.lat) < Math.min(p.lat, q.lat)) return true;
  const x = orientationSign(p, q, r), y = orientationSign(p, q, s);
  const z = orientationSign(r, s, p), w = orientationSign(r, s, q);
  return (x !== 0 && x === y) || (z !== 0 && z === w);
}

/**
 * 直線上の中間点は証明用の角から除くが、元の頂点列は辺ごとに残す。
 * 生の度と U06 格子の両方で単純・外周の向きが同じことを確認する。角の数を絞り、
 * 細かな海岸では早く諦める。凸なら全角が各支持線の同じ側にあり自己交差が無い。
 */
function outlineCertificate(shape: GeoMultiPolygon): Outline | null {
  const polygon = shape.length === 1 ? shape[0] : undefined;
  const ring = polygon?.[0];
  if (polygon === undefined || ring === undefined || ring.length < 3) return null;
  const ps: GridPoint[] = [];
  const corners: number[] = [];
  const point = (i: number): GridPoint | undefined => {
    const known = ps[i];
    if (known !== undefined) return known;
    const raw = ring[i]!;
    if (!onGrid(raw)) return undefined;
    return ps[i] = gridPoint(raw);
  };
  for (let i = 0; i < ring.length; i += 1) {
    const a = point((i + ring.length - 1) % ring.length), b = point(i), c = point((i + 1) % ring.length);
    if (a === undefined || b === undefined || c === undefined) return null;
    const side = orient(a, b, c);
    if (side === undefined) return null;
    if (side === 0) {
      if (!between(a, b, c)) return null; // 重複や折り返しを許さない。
      continue;
    }
    corners.push(i);
    if (corners.length > MAX_CORNERS) return null;
  }
  if (corners.length < 3) return null;
  const vertices = corners.map(i => ps[i]!);
  // 辞書順最小の角の向きは、単純な輪なら外周の向きと同じ。
  let extreme = 0;
  for (let j = 1; j < vertices.length; j += 1) {
    const a = vertices[j]!.cell, b = vertices[extreme]!.cell;
    if (a.lon < b.lon || (a.lon === b.lon && a.lat < b.lat)) extreme = j;
  }
  const winding = orient(vertices[(extreme + vertices.length - 1) % vertices.length]!,
    vertices[extreme]!, vertices[(extreme + 1) % vertices.length]!);
  if (winding === undefined || winding === 0) return null;
  const sides: Side[] = [], supportSides: Side[] = [];
  for (let k = 0; k < corners.length; k += 1) {
    const start = corners[k]!, end = corners[(k + 1) % corners.length]!;
    const a = ps[start]!, b = ps[end]!;
    const support = vertices.every((v, j) => j === k || j === (k + 1) % vertices.length || orient(a, b, v) === winding);
    const points = [a];
    for (let j = (start + 1) % ring.length; j !== end; j = (j + 1) % ring.length) {
      const p = ps[j]!;
      if (orient(a, b, p) !== 0 || !between(a, p, b)) return null;
      points.push(p);
    }
    points.push(b);
    const side = { a, b, points };
    sides.push(side);
    if (support) supportSides.push(side);
  }
  // 凸でなければ、残った角の辺どうしが（隣接以外）度と格子の両方で離れることを確かめる。
  // 交わるか不確かなときは省かない。凹んだ外周に穴を持つ場合も従来へ戻す。
  if (supportSides.length !== sides.length) {
    if (polygon.length > 1) return null;
    for (let i = 0; i < sides.length; i += 1) {
      for (let j = i + 2; j < sides.length; j += 1) {
        if (i === 0 && j === sides.length - 1) continue;
        const a = sides[i]!, b = sides[j]!;
        if (!separateEdges(a, b, 'raw') || !separateEdges(a, b, 'cell')) return null;
      }
    }
  }
  if (supportSides.length === 0) return null;
  return { corners: vertices, sides, supportSides, winding, shape, holes: polygon.length > 1 };
}

function validHoles(h: Outline): boolean {
  if (!h.holes) return true;
  if (h.valid === undefined) {
    const holes = h.shape[0]!.slice(1);
    // 全支持線より厳密に内側の正常な穴のみ。共有境や別の面を隠さない。
    h.valid = holes.reduce((n, r) => n + r.length, 0) <= MAX_HOLE_VERTICES &&
      holes.every(r => r.length >= 3 && r.every(raw =>
        onGrid(raw) && h.sides.every(s => orient(s.a, s.b, gridPoint(raw)) === h.winding)) &&
        !ringSelfIntersects(r.map(v => gridPoint(v).cell))) &&
      isMultiPolygonValid(h.shape);
  }
  return h.valid;
}

/**
 * 相手の全頂点が支持線の反対側にある場合だけ残す。
 * 接するなら完全に同じ辺（中間点と順序まで）か同一端点1点だけ。部分細分は旧U06が細い
 * 断片を返す反例があるため不可。離れた支持線も数値的に十分な隔たりを要求する。
 */
function separatedBySupport(a: Outline, b: Outline): boolean {
  for (const side of a.supportSides) {
    const touch: GridPoint[] = [];
    let opposite = false, unknown = false;
    for (const p of b.corners) {
      const o = orient(side.a, side.b, p);
      if (o === undefined || o === a.winding) { unknown = true; break; }
      if (o === 0) touch.push(p);
      else opposite = true;
    }
    if (unknown || !opposite) continue;
    if (touch.length === 0) {
      // 支持線と最も近い点の距離でも8セル以上。積の丸めの上界も差し引いて確認する。
      const dx = side.b.cell.lon - side.a.cell.lon, dy = side.b.cell.lat - side.a.cell.lat;
      const norm = Math.hypot(dx, dy);
      if (b.corners.every(p => {
        const x = dx * (p.cell.lat - side.a.cell.lat), y = dy * (p.cell.lon - side.a.cell.lon);
        return Math.abs(x - y) > 8 * norm + 8 * Number.EPSILON * (Math.abs(x) + Math.abs(y));
      })) return true;
      continue;
    }
    if (touch.length === 1 && (equal(touch[0]!, side.a) || equal(touch[0]!, side.b))) return true;
    if (touch.length !== 2) continue;
    const bs = b.supportSides.find(s =>
      (equal(s.a, touch[0]!) && equal(s.b, touch[1]!)) || (equal(s.a, touch[1]!) && equal(s.b, touch[0]!)));
    if (bs === undefined) continue;
    const matches = (equal(bs.a, side.a) && equal(bs.b, side.b)) || (equal(bs.a, side.b) && equal(bs.b, side.a));
    if (matches) {
      if (bs.points.length !== side.points.length) continue;
      const same = equal(bs.a, side.a);
      if (side.points.every((p, i) => equal(p, bs.points[same ? i : bs.points.length - 1 - i]!))) return true;
      continue;
    }
    // 支持線を共有しても、区間の端点だけが同じで内部が完全に離れる形は省ける。
    // 部分的に重なる区間は決して省かない。
    const axis = side.a.cell.lon === side.b.cell.lon ? 'lat' : 'lon';
    const [x1, x2] = [side.a.cell[axis], side.b.cell[axis]];
    const [y1, y2] = [bs.a.cell[axis], bs.b.cell[axis]];
    const endpointOnly = Math.max(x1,x2) === Math.min(y1,y2) || Math.max(y1,y2) === Math.min(x1,x2);
    if (endpointOnly && (equal(side.a,bs.a) || equal(side.a,bs.b) || equal(side.b,bs.a) || equal(side.b,bs.b))) return true;
  }
  return false;
}

/** 片同士の外接矩形の間に2セルより広い間隔が必ずあるか。穴も含む全頂点の外接矩形を
 * 使うので、飛び地や外周からはみ出した穴があっても報告を隠さない。軸に平行な境界接触は従来へ戻す。
 */
function piecesFarApart(a: readonly BBox[], b: readonly BBox[]): boolean {
  const margin = 2 / QUANTIZE_SCALE;
  return a.every(p => b.every(q => p.maxX + margin < q.minX || q.maxX + margin < p.minX ||
    p.maxY + margin < q.minY || q.maxY + margin < p.minY));
}

function vertexCount(shape: GeoMultiPolygon): number {
  return shape.reduce((sum, p) => sum + p.reduce((s, r) => s + r.length, 0), 0);
}

/** 検出1回の間だけ証明を覚える。上限は性能/記憶量のためで、超えた形は従来の積へ戻す。 */
export function createDisjointProof(): (a: GeoMultiPolygon, b: GeoMultiPolygon) => boolean {
  const memo = new WeakMap<GeoMultiPolygon, Outline | null>();
  const boxMemo = new WeakMap<GeoMultiPolygon, readonly BBox[] | null>();
  let vertexBudget = 0, boxBudget = 0;
  const get = (shape: GeoMultiPolygon): Outline | null => {
    const known = memo.get(shape);
    if (known !== undefined) return known;
    const n = vertexCount(shape);
    let h: Outline | null = null;
    if (vertexBudget + n <= MAX_CACHED_VERTICES) {
      h = outlineCertificate(shape);
      if (h !== null) vertexBudget += n;
    }
    memo.set(shape, h);
    return h;
  };
  const boxes = (shape: GeoMultiPolygon): readonly BBox[] | null => {
    const known = boxMemo.get(shape);
    if (known !== undefined) return known;
    let result: readonly BBox[] | null = null;
    if (shape.length > 0 && shape.length <= MAX_PIECES) {
      const n = vertexCount(shape);
      if (boxBudget + n <= MAX_CACHED_VERTICES && shape.every(p => p.length > 0 && p.every(r => r.length >= 3 && r.every(bounded)))) {
        result = shape.map(poly => multiPolygonBBox([poly])!);
        boxBudget += n;
      }
    }
    boxMemo.set(shape, result);
    return result;
  };
  return (a, b) => {
    try {
      if (a.length > 1 || b.length > 1) {
        const aa = boxes(a), bb = boxes(b);
        return aa !== null && bb !== null && piecesFarApart(aa, bb);
      }
      const aa = get(a);
      if (aa === null) return false;
      const bb = get(b);
      if (bb === null) return false;
      return (separatedBySupport(aa, bb) || separatedBySupport(bb, aa)) && validHoles(aa) && validHoles(bb);
    } catch {
      return false;
    }
  };
}
