// 新しい切り口を別の元の外周へ戻す前に、元の辺どうしに実際の共有区間があるかを格子で調べる。
// 丸めで斜めの辺から外れた点も戻すが、1〜2 目盛りの隙間を埋めてしまわないようにする（B69）。
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { samePointKey } from '../geo/seam';
import { QUANTIZE_SCALE, toCell } from '../geometry/quantize';
import { SEGMENT_RELATION, segmentRelation, roundRatio } from '../geometry/predicates';

export type BoundaryEdge = readonly [WorldCoordinate, WorldCoordinate];
const TURN = 360 * QUANTIZE_SCALE;
const cell = ({ lon, lat }: WorldCoordinate): WorldCoordinate => ({ lon: toCell(lon), lat: toCell(lat) });
const abs = (n: bigint): bigint => n < 0n ? -n : n;
const cross = (p: WorldCoordinate, q: WorldCoordinate, r: WorldCoordinate): bigint =>
  BigInt(q.lon - p.lon) * BigInt(r.lat - p.lat) - BigInt(q.lat - p.lat) * BigInt(r.lon - p.lon);
const pointKey = (p: WorldCoordinate): string => `${((p.lon % TURN) + TURN) % TURN},${p.lat}`;
const shift = ([a, b]: BoundaryEdge, delta: number): BoundaryEdge =>
  [{ lon: a.lon + delta, lat: a.lat }, { lon: b.lon + delta, lat: b.lat }];
const onLine = (edge: BoundaryEdge, p: WorldCoordinate): boolean => cross(edge[0], edge[1], p) === 0n;

/** 実際の刃と元の辺の交点を、演算前の格子座標から証明する。近くに見えた出力点から元の辺を推測しない。
 * 交点が元の辺の途中にある場合だけ返す。重なる刃ではその端点を候補にする。 */
function cutPointsOnEdge(edge: BoundaryEdge, blades: readonly BoundaryEdge[]): WorldCoordinate[] {
  const [a, b] = edge;
  const hits = new Map<string, WorldCoordinate>();
  for (const blade of blades) {
    const [p, q] = blade;
    if (Math.min(p.lat, q.lat) > Math.max(a.lat, b.lat) || Math.max(p.lat, q.lat) < Math.min(a.lat, b.lat)) continue;
    const first = Math.ceil((Math.min(a.lon, b.lon) - Math.max(p.lon, q.lon)) / TURN);
    const last = Math.floor((Math.max(a.lon, b.lon) - Math.min(p.lon, q.lon)) / TURN);
    for (let turn = first; turn <= last; turn += 1) {
      const c = { lon: p.lon + turn * TURN, lat: p.lat };
      const d = { lon: q.lon + turn * TURN, lat: q.lat };
      const hit = segmentRelation(a, b, c, d);
      let points: readonly WorldCoordinate[] = [];
      if (hit.relation === SEGMENT_RELATION.Proper) {
        // 格子の整数で交点の分数を求め、既存の丸め規則と同じ向きで丸める。
        const dx = BigInt(b.lon - a.lon), dy = BigInt(b.lat - a.lat);
        let denominator = dx * BigInt(d.lat - c.lat) - dy * BigInt(d.lon - c.lon);
        let numerator = cross(c, d, a);
        if (denominator < 0n) { denominator = -denominator; numerator = -numerator; }
        points = [{
          lon: Number(roundRatio(BigInt(a.lon) * denominator + numerator * dx, denominator)),
          lat: Number(roundRatio(BigInt(a.lat) * denominator + numerator * dy, denominator)),
        }];
      } else if (hit.relation === SEGMENT_RELATION.Endpoint && hit.point !== undefined) {
        points = [hit.point];
      } else if (hit.relation === SEGMENT_RELATION.Collinear) {
        points = [c, d];
      }
      for (const at of points) {
        if (roundedInteriorParameter(edge, at) !== undefined) hits.set(pointKey(at), at);
      }
    }
  }
  return [...hits.values()];
}

/** 2 片の両方が引く刃の辺ではなく、元の海岸線をたどる辺の新しい端点だけを選ぶ。 */
export function newBoundaryPoints(edges: readonly BoundaryEdge[], known: ReadonlySet<string>): WorldCoordinate[] {
  const uses = new Map<string, { edge: BoundaryEdge; count: number }>();
  for (const edge of edges) {
    const [a, b] = edge;
    const [from, to] = [samePointKey(a), samePointKey(b)];
    const step = toCell(b.lon) - toCell(a.lon);
    const key = from === to ? `${from} ${Math.abs(step)}` : from < to ? `${from} ${to} ${step}` : `${to} ${from} ${-step}`;
    const use = uses.get(key);
    if (use === undefined) uses.set(key, { edge, count: 1 });
    else use.count += 1;
  }
  const points = new Map<string, WorldCoordinate>();
  for (const { edge, count } of uses.values()) {
    if (count !== 1) continue;
    for (const p of edge) {
      const key = samePointKey(p);
      if (!known.has(key)) points.set(key, p);
    }
  }
  return [...points.values()];
}

/** 辺の線から丸め幅以内の格子点か。端に近いだけの点は新しい途中点にしない。 */
function roundedInteriorParameter([a, b]: BoundaryEdge, p: WorldCoordinate): bigint | undefined {
  if (p.lon < Math.min(a.lon, b.lon) - 2 || p.lon > Math.max(a.lon, b.lon) + 2 ||
      p.lat < Math.min(a.lat, b.lat) - 2 || p.lat > Math.max(a.lat, b.lat) + 2) return undefined;
  const [dx, dy, x, y] = [BigInt(b.lon - a.lon), BigInt(b.lat - a.lat), BigInt(p.lon - a.lon), BigInt(p.lat - a.lat)];
  const along = x * dx + y * dy;
  const length = dx * dx + dy * dy;
  return along > 0n && along < length && abs(dx * y - dy * x) <= 2n * (abs(dx) + abs(dy)) ? along : undefined;
}

export interface OnEdge {
  readonly edge: BoundaryEdge;
  readonly at: WorldCoordinate;
  /** 丸めで直線から外れることがある、その辺の実際の刃との交点。 */
  readonly cuttingPoints: readonly WorldCoordinate[];
}

interface CutEdge {
  readonly edge: BoundaryEdge;
  readonly cuttingPoints: readonly WorldCoordinate[];
}

/** 相手の元の辺と、同じ周で長さのある共有区間を持つものだけを得る。 */
function neighboursOf(source: OnEdge, edges: readonly CutEdge[]): OnEdge[] {
  const out: OnEdge[] = [];
  const [a, b] = source.edge;
  for (const { edge, cuttingPoints } of edges) {
    const [c, d] = edge;
    if (Math.min(c.lat, d.lat) > Math.max(a.lat, b.lat) || Math.max(c.lat, d.lat) < Math.min(a.lat, b.lat)) continue;
    const first = Math.ceil((Math.min(a.lon, b.lon) - Math.max(c.lon, d.lon)) / TURN);
    const last = Math.floor((Math.max(a.lon, b.lon) - Math.min(c.lon, d.lon)) / TURN);
    for (let turn = first; turn <= last; turn += 1) {
      const delta = turn * TURN;
      const [p, q] = shift(edge, delta);
      if (segmentRelation(a, b, p, q).relation !== SEGMENT_RELATION.Collinear) continue;
      const at = { lon: source.at.lon - delta, lat: source.at.lat };
      if (roundedInteriorParameter(edge, at) === undefined) continue;
      out.push({ edge, at, cuttingPoints });
    }
  }
  return out;
}

/** 実際に刃と交わった元の辺からだけ、共有している元の辺へ、新しく生じた境界の点を渡す。 */
export function sharedCutPointsByOutline(
  boundaries: readonly (readonly BoundaryEdge[])[],
  added: readonly (readonly WorldCoordinate[])[],
  cutters: readonly (readonly BoundaryEdge[])[],
): readonly (readonly OnEdge[])[] {
  const edges = boundaries.map((boundary, index) => {
    const blade = cutters[index]!.map(([a, b]): BoundaryEdge => [cell(a), cell(b)]);
    return boundary.map(([a, b]): CutEdge => {
      const edge: BoundaryEdge = [cell(a), cell(b)];
      return { edge, cuttingPoints: cutPointsOnEdge(edge, blade) };
    });
  });
  const shared = edges.map((): OnEdge[] => []);
  const bounds = edges.map((boundary) => boundary.flatMap(({ edge }) => edge).reduce(({ west, east, south, north }, p) => ({
    west: Math.min(west, p.lon), east: Math.max(east, p.lon), south: Math.min(south, p.lat), north: Math.max(north, p.lat),
  }), { west: Infinity, east: -Infinity, south: Infinity, north: -Infinity }));
  for (const [source, points] of added.entries()) {
    if (points.length === 0) continue;
    const a = bounds[source]!;
    const neighbours = bounds.flatMap((b, i) => i !== source && a.south <= b.north && a.north >= b.south &&
      Math.ceil((a.west - b.east) / TURN) <= Math.floor((a.east - b.west) / TURN) ? [i] : []);
    if (neighbours.length === 0) continue;
    const newCorners = new Set(points.map((point) => pointKey(cell(point))));
    for (const { edge, cuttingPoints } of edges[source]!) {
      for (const at of cuttingPoints) {
        if (!newCorners.has(pointKey(at))) continue;
        const from: OnEdge = { edge, at, cuttingPoints };
        for (const i of neighbours) {
          for (const to of neighboursOf(from, edges[i]!)) {
            shared[i]!.push(to);
            shared[source]!.push(from);
          }
        }
      }
    }
  }
  return shared;
}

/** 元の共有辺そのものか、その辺を切った区間にだけ点を渡す。近隣の別の穴の辺には渡さない。 */
export function sharedPointsOnEdge(from: WorldCoordinate, to: WorldCoordinate, evidence: readonly OnEdge[]):
  readonly { readonly coordinate: WorldCoordinate; readonly parameter: number }[] {
  const edge: BoundaryEdge = [cell(from), cell(to)];
  const [a, b] = edge;
  const found = new Map<string, { coordinate: WorldCoordinate; parameter: number }>();
  for (const item of evidence) {
    const first = Math.ceil((Math.min(a.lon, b.lon) - 2 - item.at.lon) / TURN);
    const last = Math.floor((Math.max(a.lon, b.lon) + 2 - item.at.lon) / TURN);
    for (let turn = first; turn <= last; turn += 1) {
      const delta = turn * TURN;
      const at = { lon: item.at.lon + delta, lat: item.at.lat };
      const along = roundedInteriorParameter(edge, at);
      if (along === undefined) continue;
      const line = shift(item.edge, delta);
      // 元の辺そのもの、または実際の刃で切られた端だけを持つ断片に限る。
      // 片端が接するだけの近接した穴などは、近さを理由に通してはならない。
      const supports = (p: WorldCoordinate): boolean => onLine(line, p) ||
        item.cuttingPoints.some((q) => p.lon === q.lon + delta && p.lat === q.lat);
      if (!supports(a) || !supports(b)) continue;
      found.set(`${at.lon},${at.lat}`, { coordinate: createCoordinate(at.lon / QUANTIZE_SCALE, at.lat / QUANTIZE_SCALE), parameter: Number(along) });
    }
  }
  return [...found.values()];
}
