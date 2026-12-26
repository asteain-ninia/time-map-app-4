// 分断線のうち、極に届く所の描き方。分割の計算は変えず、確定した切り口が通る場所を線の形で返す（技術方針 §6.27）。
//
// 切り口が極の土地に入ると、記録では、極へ向かう最後の点の経線に沿う。最後の点は次のとおり。
//   - 世界を一周する輪郭を持つ面で、線の点が極の上にあるときは、線の前後の点（計算の前に線をそろえるため）。
//   - それ以外（普通の面、地図の上端・下端の外まで描いた線）は、極までの間で面の輪郭を最後に横切る点。横切らなければ
//     線の前後の点（計算の後に片をそろえるため）。
// 極が面の土地に無いときと、極まで届かない線は、描いたままである。
//
// 純粋（I/O・時計・乱数なし）。

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { wholeTurnsOver } from '../geo/seam';
import { POINT_LOCATION, segmentsIntersect } from '../geometry/predicates';
import { QUANTIZE_SCALE } from '../geometry/quantize';
import { continuousCorners, isPole, POLE_LAT } from '../world-ring/pole-corner';
import { circlingCoast, developedRing, isReadableRing, locateInWorldArea, WORLD_RING_KIND, type WorldArea } from '../world-ring/world-ring';
import { KNIFE_LINE_KIND, type KnifeLine } from './knife-line';

type Path = readonly WorldCoordinate[];

const beyond = ({ lat }: WorldCoordinate): boolean => Math.abs(lat) >= POLE_LAT;
/** 目盛り 1 つ分（度）。 */
const GRID = 1 / QUANTIZE_SCALE;

/** 面 `landOf()` を分断線 `line` で切るときの、切り口の通る線。閉じた線では、閉じる辺を除いた輪の点を返す。 */
export function drawnCut(line: KnifeLine, landOf: () => WorldArea): Path {
  if (line.points.length < 2 || !line.points.some(beyond)) return line.points;
  const land = landOf();
  if (!land.every((piece) => [piece.outer, ...piece.holes].every(isReadableRing))) return line.points;
  const closed = line.kind === KNIFE_LINE_KIND.Closed;
  const circling = land.some((piece) => [piece.outer, ...piece.holes].some(({ kind }) => kind === WORLD_RING_KIND.Circling));
  const points = !circling ? line.points : closed ? continuousCorners(line.points) : uprightAtPoles(line.points);
  const start = closed ? points.findIndex((p) => !beyond(p)) : 0;
  if (start < 0) return points;
  const ordered = [...points.slice(start), ...points.slice(0, start)];
  const coasts = [...coastsOf(land), closed ? [...points, points[0]!] : points];
  const out: WorldCoordinate[] = [];
  for (let i = 0; i < ordered.length; i += 1) {
    const point = ordered[i]!;
    if (!beyond(point)) {
      out.push(point);
      continue;
    }
    const first = i;
    while (i + 1 < ordered.length && beyond(ordered[i + 1]!)) i += 1;
    const before = ordered[first - 1];
    const after = ordered[i + 1] ?? (closed ? ordered[0] : undefined);
    const entry = before === undefined ? undefined : poleApproach(before, point, coasts, land);
    const exit = after === undefined ? undefined : poleApproach(after, ordered[i]!, coasts, land);
    if (entry?.reaches === true || exit?.reaches === true) out.push(...(entry?.path ?? []), ...[...(exit?.path ?? [])].reverse());
    else out.push(...ordered.slice(first, i + 1));
  }
  return out;
}

/** 開いた線の極の点を、両隣の点の経線の上の極の点に開く。 */
const uprightAtPoles = (points: Path): Path =>
  points.flatMap((point, i) => {
    if (!isPole(point)) return [point];
    const beside = [points[i - 1], points[i + 1]].flatMap((p) => (p === undefined || isPole(p) ? [] : [createCoordinate(p.lon, point.lat)]));
    return beside.length === 0 ? [point] : beside;
  });

/** 点 `from` から極の点か地図の外の点 `to` へ向かう切り口の、`from` より後の極までの点。`reaches` は、着いた先が土地か。 */
function poleApproach(
  from: WorldCoordinate,
  to: WorldCoordinate,
  coasts: readonly Path[],
  land: WorldArea,
): { readonly path: Path; readonly reaches: boolean } {
  const pole = Math.sign(to.lat) * POLE_LAT;
  const at = createCoordinate(from.lon + ((to.lon - from.lon) * (pole - from.lat)) / (to.lat - from.lat), pole);
  if (locateInWorldArea(createCoordinate(at.lon, pole - Math.sign(pole) * GRID), land) === POINT_LOCATION.Outside) {
    return { path: [at], reaches: false };
  }
  const crossed = lastCrossing(from, at, coasts);
  return { path: [...(crossed === undefined ? [] : [crossed]), createCoordinate((crossed ?? from).lon, pole)], reaches: true };
}

/** 線分 `from`→`to` が輪郭を横切る点のうち、`to` にいちばん近いもの。 */
function lastCrossing(from: WorldCoordinate, to: WorldCoordinate, coasts: readonly Path[]): WorldCoordinate | undefined {
  const [west, east] = [Math.min(from.lon, to.lon), Math.max(from.lon, to.lon)];
  let last: WorldCoordinate | undefined;
  for (const coast of coasts) {
    for (let i = 1; i < coast.length; i += 1) {
      const [c, d] = [coast[i - 1]!, coast[i]!];
      for (const turn of wholeTurnsOver(Math.min(c.lon, d.lon), Math.max(c.lon, d.lon), west, east)) {
        const { point } = segmentsIntersect(from, to, createCoordinate(c.lon + turn, c.lat), createCoordinate(d.lon + turn, d.lat));
        if (point === undefined || beyond(point) || (point.lon === from.lon && point.lat === from.lat)) continue;
        if (last === undefined || Math.abs(to.lat - point.lat) < Math.abs(to.lat - last.lat)) last = point;
      }
    }
  }
  return last;
}

/** 輪郭の線。世界を一周する輪は 1 周分の海岸線、普通の輪は閉じた列。 */
const coastsOf = (land: WorldArea): Path[] =>
  land.flatMap(({ outer, holes }) => [outer, ...holes]).map((ring) => {
    if (ring.kind === WORLD_RING_KIND.Circling) return circlingCoast(ring, { first: 0, last: 0 });
    const loop = developedRing(ring);
    return [...loop, ...loop.slice(0, 1)];
  });
