// 集合演算の出力を格子に丸める前に、消された元の境界の頂点を戻す。
import type { WorldCoordinate } from '../coordinate';
import { QUANTIZE_SCALE } from './quantize';
import type { GeoMultiPolygon, GeoRing } from './types';

type Point = readonly [bigint, bigint];
const cell = (p: WorldCoordinate): Point => [BigInt(Math.round(p.lon * QUANTIZE_SCALE)), BigInt(Math.round(p.lat * QUANTIZE_SCALE))];
const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
const cross = (a: Point, b: Point): bigint => a[0] * b[1] - a[1] * b[0];
const dot = (a: Point, b: Point): bigint => a[0] * b[0] + a[1] * b[1];

type Segment = { readonly a: Point; readonly b: Point; readonly delta: Point };
const segment = (a: Point, b: Point): Segment => ({ a, b, delta: sub(b, a) });
interface Run {
  readonly line: Segment;
  readonly points: GeoRing;
  readonly keys: readonly number[];
  readonly axis: 0 | 1;
  readonly ends: readonly (readonly [number, number])[];
}

const ringEdges = (ring: GeoRing): Segment[] => {
  const points = ring.map(cell);
  return points.map((a, i) => segment(a, points[(i + 1) % points.length]!));
};

function straightRuns(ring: GeoRing, clip: readonly Segment[]): Run[] {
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
      const line = segment(cell(points[0]!), cell(points.at(-1)!));
      const axis = line.delta[0] !== 0n ? 0 : 1;
      const ends = points.map((p) => [p.lon, p.lat] as const);
      for (const cutter of clip) {
        const q = exactIntersection(line, cutter);
        if (q !== undefined) ends.push(q);
      }
      out.push({ line, points, keys: points.map((p) => Number(cell(p)[axis])), axis, ends });
    }
    i = after;
  }
  return out;
}

/** 格子の線分同士が交わる位置。分数のまま区間を検査し、照合用にだけ浮動小数へ戻す。 */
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

// 核の未丸め交点を、厳密な分数から得た候補の同一位置に照合する幅。
// 目盛りの 1/10000。丸め後の辺から近いだけの点は候補にしない。
const MATCH = 1 / QUANTIZE_SCALE / 10000;
const near = (p: WorldCoordinate, [x, y]: readonly [number, number]): boolean =>
  Math.abs(p.lon - x) <= MATCH && Math.abs(p.lat - y) <= MATCH;

function fitsCutter(p: WorldCoordinate, edge: Segment): boolean {
  const x = p.lon - Number(edge.a[0]) / QUANTIZE_SCALE;
  const y = p.lat - Number(edge.a[1]) / QUANTIZE_SCALE;
  const dx = Number(edge.delta[0]) / QUANTIZE_SCALE;
  const dy = Number(edge.delta[1]) / QUANTIZE_SCALE;
  return Math.abs(dx * y - dy * x) <= MATCH * (Math.abs(dx) + Math.abs(dy)) &&
    x >= Math.min(0, dx) - MATCH && x <= Math.max(0, dx) + MATCH &&
    y >= Math.min(0, dy) - MATCH && y <= Math.max(0, dy) + MATCH;
}

/**
 * 元の輪の連続した一直線と、確認できた元頂点・刃との交点だけを根拠に戻す。
 * 複数の元の境が当たる辺や、別の刃の辺でもありうる場合は推測しない。
 */
export function restoreCutBoundary(raw: GeoMultiPolygon, subject: GeoMultiPolygon, clip: GeoMultiPolygon): GeoMultiPolygon {
  const cutter = clip.flatMap((polygon) => polygon.flatMap(ringEdges));
  const runs = subject.flatMap((polygon) => polygon.flatMap((ring) => straightRuns(ring, cutter)));
  if (runs.length === 0) return raw;
  const buckets = new Map<string, { readonly run: Run; readonly point: readonly [number, number] }[]>();
  const bucket = (v: number): number => Math.floor(v * QUANTIZE_SCALE);
  const key = (x: number, y: number): string => `${x},${y}`;
  for (const run of runs) for (const point of run.ends) {
    const k = key(bucket(point[0]), bucket(point[1]));
    const found = buckets.get(k);
    if (found === undefined) buckets.set(k, [{ run, point }]);
    else found.push({ run, point });
  }
  const supports = (p: WorldCoordinate): Set<Run> => {
    const x = bucket(p.lon);
    const y = bucket(p.lat);
    const found = new Set<Run>();
    for (let dx = -1; dx <= 1; dx += 1) for (let dy = -1; dy <= 1; dy += 1) {
      for (const hit of buckets.get(key(x + dx, y + dy)) ?? []) {
        if (near(p, hit.point)) found.add(hit.run);
      }
    }
    return found;
  };
  const keyOf = (p: WorldCoordinate): string => cell(p).join(',');
  const candidates = (a: WorldCoordinate, b: WorldCoordinate): WorldCoordinate[] => {
    const right = supports(b);
    const matching = [...supports(a)].filter((run) => right.has(run));
    if (matching.length !== 1) return [];
    const run = matching[0]!;
    if (cutter.some((edge) => fitsCutter(a, edge) && fitsCutter(b, edge) &&
        (cross(run.line.delta, edge.delta) !== 0n || cross(run.line.delta, sub(edge.a, run.line.a)) !== 0n))) return [];
    const param = (p: WorldCoordinate): number => (run.axis === 0 ? p.lon : p.lat) * QUANTIZE_SCALE;
    const from = param(a);
    const to = param(b);
    const between = run.points.filter((_, j) => run.keys[j]! > Math.min(from, to) + MATCH * QUANTIZE_SCALE &&
      run.keys[j]! < Math.max(from, to) - MATCH * QUANTIZE_SCALE);
    if ((from < to) !== (run.keys[0]! < run.keys.at(-1)!)) between.reverse();
    return between;
  };
  return raw.map((polygon) => polygon.map((ring) => {
    const present = new Set(ring.map(keyOf));
    const hits = ring.map((a, i) => candidates(a, ring[(i + 1) % ring.length]!));
    const counts = new Map<string, number>();
    for (const hit of hits) for (const p of hit) {
      const k = keyOf(p);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return ring.flatMap((a, i) => [a, ...hits[i]!.filter((p) => {
      const k = keyOf(p);
      return !present.has(k) && counts.get(k) === 1;
    })]);
  }));
}
