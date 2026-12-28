// 作図中の輪の、描く線の場所。面・穴・飛び地の追加と、穴あけの範囲が使う。
//
// 極に触れる角は、確定と同じ決まり（`domain/world-ring/pole-corner.ts`）でそろえてから、置いた辺と閉じる辺に分ける。
// まだ輪にならない 2 点までの列は、極へ向かう辺を、極でないほうの点の経線に沿わせる。極に触れない列と、上の決まりで
// 読めない列は、置いた場所のまま返す。

import { createCoordinate, type WorldCoordinate } from '../domain/coordinate';
import { placedShortWay } from '../domain/geo/long-edge';
import { alignedOrder, alongMeridian, continuousCorners, isPole } from '../domain/world-ring/pole-corner';

type Path = readonly WorldCoordinate[];

export interface DraftOutline {
  /** 置いた点を順に結ぶ線。 */
  readonly placed: Path;
  /** 最後の点から最初の点へ戻る線。 */
  readonly closing: Path;
  /** 最後の点からカーソルまでの線。最後の点はカーソルの点。カーソルが無ければ空。 */
  readonly cursor: Path;
  /** 輪の頂点。確定するとこの場所に頂点ができる。 */
  readonly corners: Path;
  /** カーソルの点も頂点に数えた輪。 */
  readonly withCursor: Path;
}

/**
 * `points` は連続する経度で置いた点、`cursor` は次に置く点。`closes` は、閉じて面になる形かどうか（線情報なら偽）。
 * `written` は、置いた点の並びから、確定時に記録する並びを得る（面の追加だけが、土地の側を選ぶために渡す）。
 */
export function draftOutline(
  points: Path,
  cursor: WorldCoordinate | null,
  closes = true,
  written: (points: Path) => Path = (path) => path,
): DraftOutline {
  const placed = closes ? placedPaths(written(points)) : asDrawn(points);
  const next = cursor === null ? [] : [placedShortWay(points.at(-1), cursor)];
  return {
    ...placed,
    cursor: cursor === null ? [] : cursorPath(placed.placed.at(-1), cursor, closes),
    withCursor: closes ? continuousCorners(written([...points, ...next])) : [...points, ...next],
  };
}

type PlacedPaths = Pick<DraftOutline, 'placed' | 'closing' | 'corners'>;

const asDrawn = (points: Path): PlacedPaths => ({
  placed: points,
  closing: points.length < 2 ? [] : [points.at(-1)!, points[0]!],
  corners: points,
});

function placedPaths(points: Path): PlacedPaths {
  if (points.length === 2) return asDrawn(alongMeridian(points[0]!, points[1]!) ?? points);
  const order = points.length < 3 ? undefined : alignedOrder(points);
  if (order === undefined || order === 'aligned') return asDrawn(points);
  // 最初と最後の点が極なら、開いた角のうち、極でない隣の経線の上の点までが置いた線である。
  const n = points.length;
  const inland = points.flatMap((p, i) => (isPole(p) ? [] : [i]));
  const m = order.length;
  const start = isPole(points[0]!) ? order.indexOf(inland[0]!) - 1 + m : order.indexOf(0);
  const end = isPole(points[n - 1]!) ? order.indexOf(inland.at(-1)!) + 1 : order.indexOf(n - 1);
  const corners: WorldCoordinate[] = [];
  for (let k = 0; k < m; k += 1) {
    const point = order[(start + k) % m]!;
    corners.push(placedShortWay(corners.at(-1), typeof point === 'number' ? points[point]! : point));
  }
  // 最初と最後が同じ極の点に開いたときは、置いた線だけで輪が閉じる。
  const last = (((end - start) % m) + m) % m || m;
  const around = [...corners, placedShortWay(corners.at(-1), corners[0]!)];
  return { placed: around.slice(0, last + 1), closing: around.slice(last), corners };
}

function cursorPath(from: WorldCoordinate | undefined, cursor: WorldCoordinate, closes: boolean): Path {
  const at = placedShortWay(from, cursor);
  if (from === undefined) return [at];
  if (!closes || isPole(from) === isPole(at)) return [from, at];
  return isPole(at)
    ? [from, createCoordinate(from.lon, at.lat)]
    : [from, createCoordinate(at.lon, from.lat), at];
}
