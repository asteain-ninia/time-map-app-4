// 新しい切り口を別の元の外周へ戻す前に、元の辺どうしに実際の共有区間があるかを格子で調べる。
// 丸めで斜めの辺から外れた点も戻すが、1〜2 目盛りの隙間を埋めてしまわないようにする（B69）。
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { samePointKey } from '../geo/seam';
import { QUANTIZE_SCALE, toCell } from '../geometry/quantize';
import { SEGMENT_RELATION, segmentRelation } from '../geometry/predicates';

export type BoundaryEdge = readonly [WorldCoordinate, WorldCoordinate];
const TURN = 360 * QUANTIZE_SCALE;
const cell = ({ lon, lat }: WorldCoordinate): WorldCoordinate => ({ lon: toCell(lon), lat: toCell(lat) });
const abs = (n: bigint): bigint => n < 0n ? -n : n;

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
}

/** 辺の周に点を合わせて、元の境界上にある候補を得る。引数は格子の整数。 */
function onEdges(edges: readonly BoundaryEdge[], point: WorldCoordinate): OnEdge[] {
  const out: OnEdge[] = [];
  for (const edge of edges) {
    const [a, b] = edge;
    if (point.lat < Math.min(a.lat, b.lat) - 2 || point.lat > Math.max(a.lat, b.lat) + 2) continue;
    const first = Math.ceil((Math.min(a.lon, b.lon) - 2 - point.lon) / TURN);
    const last = Math.floor((Math.max(a.lon, b.lon) + 2 - point.lon) / TURN);
    for (let turn = first; turn <= last; turn += 1) {
      const at = { lon: point.lon + turn * TURN, lat: point.lat };
      if (roundedInteriorParameter(edge, at) !== undefined) out.push({ edge, at });
    }
  }
  return out;
}

const overlap = (a: OnEdge, b: OnEdge): boolean => {
  const delta = a.at.lon - b.at.lon;
  const [p, q] = b.edge.map(({ lon, lat }) => ({ lon: lon + delta, lat }));
  return segmentRelation(a.edge[0], a.edge[1], p!, q!).relation === SEGMENT_RELATION.Collinear;
};

/** 新しい点を、実際に元の辺を共有する外周の間だけで渡す。周の違いも同じ格子で調べる。 */
export function sharedCutPointsByOutline(
  boundaries: readonly (readonly BoundaryEdge[])[],
  added: readonly (readonly WorldCoordinate[])[],
): readonly (readonly OnEdge[])[] {
  const edges = boundaries.map((boundary) => boundary.map(([a, b]): BoundaryEdge => [cell(a), cell(b)]));
  const shared = edges.map((): OnEdge[] => []);
  const bounds = edges.map((boundary) => boundary.flat().reduce(({ west, east, south, north }, p) => ({
    west: Math.min(west, p.lon), east: Math.max(east, p.lon), south: Math.min(south, p.lat), north: Math.max(north, p.lat),
  }), { west: Infinity, east: -Infinity, south: Infinity, north: -Infinity }));
  for (const [source, points] of added.entries()) {
    if (points.length === 0) continue;
    const a = bounds[source]!;
    // 共通の辺がある場合は、元の外接矩形もどこか同じ周で接する。離れた島の辺は一度も調べない。
    const neighbours = bounds.flatMap((b, i) => i !== source && a.south <= b.north && a.north >= b.south &&
      Math.ceil((a.west - b.east) / TURN) <= Math.floor((a.east - b.west) / TURN) ? [i] : []);
    if (neighbours.length === 0) continue;
    const seen = new Set<string>();
    for (const point of points) {
      const p = cell(point);
      const key = `${((p.lon % TURN) + TURN) % TURN},${p.lat}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const from = onEdges(edges[source]!, p);
      if (from.length === 0) continue;
      for (const i of neighbours) {
        const to = onEdges(edges[i]!, p);
        for (const a of from) for (const b of to) {
          if (!overlap(a, b)) continue;
          shared[i]!.push(b);
          shared[source]!.push(a);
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
  const cross = (p: WorldCoordinate, q: WorldCoordinate, r: WorldCoordinate): bigint =>
    BigInt(q.lon - p.lon) * BigInt(r.lat - p.lat) - BigInt(q.lat - p.lat) * BigInt(r.lon - p.lon);
  const onLine = (line: BoundaryEdge, p: WorldCoordinate): boolean => cross(line[0], line[1], p) === 0n;
  const nearLine = (line: BoundaryEdge, p: WorldCoordinate): boolean => {
    const [p0, p1] = line;
    const dx = abs(BigInt(p1.lon - p0.lon));
    const dy = abs(BigInt(p1.lat - p0.lat));
    return abs(cross(p0, p1, p)) <= 2n * (dx + dy);
  };
  const found = new Map<string, { coordinate: WorldCoordinate; parameter: number }>();
  for (const item of evidence) {
    const first = Math.ceil((Math.min(a.lon, b.lon) - 2 - item.at.lon) / TURN);
    const last = Math.floor((Math.max(a.lon, b.lon) + 2 - item.at.lon) / TURN);
    for (let turn = first; turn <= last; turn += 1) {
      const delta = turn * TURN;
      const at = { lon: item.at.lon + delta, lat: item.at.lat };
      const along = roundedInteriorParameter(edge, at);
      if (along === undefined) continue;
      const line = item.edge.map(({ lon, lat }) => ({ lon: lon + delta, lat })) as [WorldCoordinate, WorldCoordinate];
      // 辺の端がともに丸めだけの幅にあって、少なくとも一方が元の辺の直線に載っていること。
      // 平行に接近するだけの辺（別の穴など）を候補にしない。
      if (!nearLine(line, a) || !nearLine(line, b) || (!onLine(line, a) && !onLine(line, b))) continue;
      found.set(`${at.lon},${at.lat}`, { coordinate: createCoordinate(at.lon / QUANTIZE_SCALE, at.lat / QUANTIZE_SCALE), parameter: Number(along) });
    }
  }
  return [...found.values()];
}
