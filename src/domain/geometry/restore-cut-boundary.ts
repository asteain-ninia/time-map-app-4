// 集合演算の出力を座標の格子へ丸める前に、失われた元の境界の頂点を復元する。
import type { WorldCoordinate } from '../coordinate';
import { insertBoundaryVertices } from './insert-boundary-vertices';
import { QUANTIZE_SCALE, toCell } from './quantize';
import type { GeoMultiPolygon, GeoRing } from './types';

type Point = readonly [bigint, bigint];
const cell = (p: WorldCoordinate): Point => [BigInt(toCell(p.lon)), BigInt(toCell(p.lat))];
const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
const cross = (a: Point, b: Point): bigint => a[0] * b[1] - a[1] * b[0];
const dot = (a: Point, b: Point): bigint => a[0] * b[0] + a[1] * b[1];

type Segment = {
  readonly a: Point; readonly b: Point; readonly delta: Point;
  readonly min: Point; readonly max: Point;
};
const segment = (a: Point, b: Point): Segment => ({
  a, b, delta: sub(b, a),
  min: [a[0] < b[0] ? a[0] : b[0], a[1] < b[1] ? a[1] : b[1]],
  max: [a[0] > b[0] ? a[0] : b[0], a[1] > b[1] ? a[1] : b[1]],
});
/** 外接矩形が重ならない線分同士は交わらない。交点を厳密に計算する前の絞り込みに使う。 */
const boxesOverlap = (a: Segment, b: Segment): boolean =>
  a.min[0] <= b.max[0] && b.min[0] <= a.max[0] && a.min[1] <= b.max[1] && b.min[1] <= a.max[1];
interface Endpoint {
  readonly coordinate: readonly [number, number];
  readonly cutter?: Segment;
}

interface Run {
  readonly line: Segment;
  readonly points: GeoRing;
  readonly keys: readonly number[];
  readonly axis: 0 | 1;
  readonly ends: readonly Endpoint[];
}

const ringEdges = (ring: GeoRing): Segment[] => {
  const points = ring.map(cell);
  return points.map((a, i) => segment(a, points[(i + 1) % points.length]!));
};

function straightRuns(ring: GeoRing, clip: readonly Segment[], includePoint: (point: WorldCoordinate) => boolean): Run[] {
  const source = ringEdges(ring);
  const bend = (i: number): boolean => {
    const before = source[(i - 1 + source.length) % source.length]!.delta;
    const after = source[i]!.delta;
    return cross(before, after) !== 0n || dot(before, after) <= 0n;
  };
  const start = source.findIndex((_, i) => bend(i));
  if (start < 0) return [];
  const out: Run[] = [];
  for (let i = 0; i < ring.length;) {
    let after = i + 1;
    while (after < ring.length && !bend((start + after) % ring.length)) after += 1;
    if (after > i + 1) {
      const points = Array.from({ length: after - i + 1 }, (_, n) => ring[(start + i + n) % ring.length]!);
      if (!points.slice(1, -1).some(includePoint)) { i = after; continue; }
      const line = segment(cell(points[0]!), cell(points.at(-1)!));
      const axis = line.delta[0] !== 0n ? 0 : 1;
      const ends: Endpoint[] = points.map((p) => ({ coordinate: [p.lon, p.lat] }));
      for (const cutter of clip) {
        if (!boxesOverlap(line, cutter)) continue;
        const q = exactIntersection(line, cutter);
        if (q !== undefined) ends.push({ coordinate: q, cutter });
      }
      out.push({ line, points, keys: points.map((p) => Number(cell(p)[axis])), axis, ends });
    }
    i = after;
  }
  return out;
}

/**
 * 座標の格子上の線分同士の交点を求める。分数のまま区間内にあるかを検査し、照合用にだけ浮動小数点へ
 * 戻す。
 */
function exactIntersection(a: Segment, b: Segment): readonly [number, number] | undefined {
  let divisor = cross(a.delta, b.delta);
  if (divisor === 0n) return undefined;
  const offset = sub(b.a, a.a);
  let t = cross(offset, b.delta);
  let u = cross(offset, a.delta);
  if (divisor < 0n) { divisor = -divisor; t = -t; u = -u; }
  if (t < 0n || t > divisor || u < 0n || u > divisor) return undefined;
  const at = (i: 0 | 1): number => Number(a.a[i] * divisor + t * a.delta[i]) / Number(divisor) / QUANTIZE_SCALE;
  return [at(0), at(1)];
}

// 計算ライブラリが出力した丸め前の交点を、厳密な分数から求めた候補と同じ位置かどうか照合する許容
// 幅。座標の格子の 1 セルの 1/10000 である。丸め後の辺に近いだけの点は候補にしない。
const MATCH = 1 / QUANTIZE_SCALE / 10000;
const near = (p: WorldCoordinate, [x, y]: readonly [number, number]): boolean =>
  Math.abs(p.lon - x) <= MATCH && Math.abs(p.lat - y) <= MATCH;

function fitsSupport(p: WorldCoordinate, edge: Segment): boolean {
  const x = p.lon - Number(edge.a[0]) / QUANTIZE_SCALE;
  const y = p.lat - Number(edge.a[1]) / QUANTIZE_SCALE;
  const dx = Number(edge.delta[0]) / QUANTIZE_SCALE;
  const dy = Number(edge.delta[1]) / QUANTIZE_SCALE;
  return x >= Math.min(0, dx) - MATCH && x <= Math.max(0, dx) + MATCH &&
    y >= Math.min(0, dy) - MATCH && y <= Math.max(0, dy) + MATCH &&
    Math.abs(dx * y - dy * x) <= MATCH * (Math.abs(dx) + Math.abs(dy));
}

/**
 * ほぼ平行な線分の交点は、元の辺と分断線の両方に沿った細い帯で照合する。
 * 帯が長く重なる場合でも、座標の格子の 0.5 セルを超えるずれは認めない。
 * 0.5 セルの境界をまたいだときも、出力自体の丸め方は変えない。
 */
function matchesEndpoint(p: WorldCoordinate, endpoint: Endpoint, run: Run): boolean {
  const [x, y] = endpoint.coordinate;
  if (near(p, endpoint.coordinate)) return true;
  const blade = endpoint.cutter;
  if (blade === undefined || !fitsSupport(p, run.line) || !fitsSupport(p, blade)) return false;
  const [sx, sy] = run.line.delta.map(Number) as [number, number];
  const [bx, by] = blade.delta.map(Number) as [number, number];
  const det = Math.abs(Number(cross(run.line.delta, blade.delta)));
  const sourceWidth = Math.abs(sx) + Math.abs(sy);
  const bladeWidth = Math.abs(bx) + Math.abs(by);
  const halfCell = 0.5 / QUANTIZE_SCALE;
  // 2 直線の外積の最大誤差から、逆行列を使って座標軸方向の許容幅を求める。
  const bound = (sourceAxis: number, bladeAxis: number): number => Math.min(halfCell,
    MATCH * (1 + (Math.abs(sourceAxis) * bladeWidth + Math.abs(bladeAxis) * sourceWidth) / det));
  return det !== 0 && Math.abs(p.lon - x) <= bound(sx, bx) && Math.abs(p.lat - y) <= bound(sy, by);
}

/**
 * 元のリングの連続した直線区間と、確認できた元の頂点および分断線との交点だけを根拠に頂点を
 * 復元する。複数の元の境界が当たる辺や、別の分断線の辺である可能性がある場合は推測で復元しない。
 */
export function restoreCutBoundary(
  raw: GeoMultiPolygon,
  subject: GeoMultiPolygon,
  clip: GeoMultiPolygon,
  includePoint: (point: WorldCoordinate) => boolean = () => true,
): GeoMultiPolygon {
  const cutter = clip.flatMap((polygon) => polygon.flatMap(ringEdges));
  const runs = subject.flatMap((polygon) => polygon.flatMap((ring) => straightRuns(ring, cutter, includePoint)));
  if (runs.length === 0) return raw;
  const buckets = new Map<string, { readonly run: Run; readonly endpoint: Endpoint }[]>();
  const bucket = (v: number): number => Math.floor(v * QUANTIZE_SCALE);
  const key = (x: number, y: number): string => `${x},${y}`;
  for (const run of runs) for (const endpoint of run.ends) {
    const k = key(bucket(endpoint.coordinate[0]), bucket(endpoint.coordinate[1]));
    const found = buckets.get(k);
    if (found === undefined) buckets.set(k, [{ run, endpoint }]);
    else found.push({ run, endpoint });
  }
  const supports = (p: WorldCoordinate): Set<Run> => {
    const x = bucket(p.lon);
    const y = bucket(p.lat);
    const found = new Set<Run>();
    for (let dx = -1; dx <= 1; dx += 1) for (let dy = -1; dy <= 1; dy += 1) {
      for (const hit of buckets.get(key(x + dx, y + dy)) ?? []) {
        if (matchesEndpoint(p, hit.endpoint, hit.run)) found.add(hit.run);
      }
    }
    return found;
  };
  const keyOf = (p: WorldCoordinate): string => cell(p).join(',');
  const sourceEdges = subject.flatMap((polygon) => polygon.flatMap(ringEdges));
  const otherSupports = [...cutter, ...sourceEdges];
  const candidates = (a: WorldCoordinate, b: WorldCoordinate) => {
    const right = supports(b);
    const matching = [...supports(a)].filter((run) => right.has(run));
    if (matching.length !== 1) return [];
    const run = matching[0]!;
    const param = (p: WorldCoordinate): number => (run.axis === 0 ? p.lon : p.lat) * QUANTIZE_SCALE;
    const from = param(a);
    const to = param(b);
    const between = run.points.filter((point, j) => includePoint(point) && run.keys[j]! > Math.min(from, to) + MATCH * QUANTIZE_SCALE &&
      run.keys[j]! < Math.max(from, to) - MATCH * QUANTIZE_SCALE);
    if (between.length === 0) return [];
    if (otherSupports.some((edge) => fitsSupport(a, edge) && fitsSupport(b, edge) &&
        (cross(run.line.delta, edge.delta) !== 0n || cross(run.line.delta, sub(edge.a, run.line.a)) !== 0n))) return [];
    return between.map((coordinate) => ({ coordinate, parameter: Math.abs(param(coordinate) - from) }));
  };
  return raw.map((polygon) => polygon.map((ring) => {
    const present = new Set(ring.map(keyOf));
    const hits = ring.map((a, i) => candidates(a, ring[(i + 1) % ring.length]!));
    const counts = new Map<string, number>();
    for (const hit of hits) for (const p of hit) {
      const k = keyOf(p.coordinate);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return insertBoundaryVertices(ring, (_a, _b, i) => hits[i]!.filter((p) => {
      const k = keyOf(p.coordinate);
      return !present.has(k) && counts.get(k) === 1;
    }));
  }));
}
