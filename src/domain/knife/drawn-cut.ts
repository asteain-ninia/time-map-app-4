// 極の点を持つ分断線の読み方。分割の計算と、地図に描く仮の線が、同じ 1 本を使う（技術方針 §6.27）。
//
// 極に着く線は、両隣の点の経線に沿ってまっすぐ極へ向かう。極は 1 つの点なので、極の点の経度は使わない。
//
// 純粋（I/O・時計・乱数なし）。

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { placedShortWay } from '../geo/long-edge';
import { continuousCorners, isPole, POLE_CORNER_PROBLEM, poleCornerProblem } from '../world-ring/pole-corner';
import { KNIFE_LINE_KIND, type KnifeLine } from './knife-line';

type Path = readonly WorldCoordinate[];

/**
 * 分断線の点の並び。極の点は、両隣の点の経線の上の極の点に開く。閉じた線では、閉じる辺を除いた輪の点を返す。北極の点と
 * 南極の点が隣り合う線は、どの経線に沿うかが決まらないので undefined。
 */
export function cutPath({ kind, points }: KnifeLine): Path | undefined {
  if (kind === KNIFE_LINE_KIND.Open) return openPath(points);
  return poleCornerProblem(points) === POLE_CORNER_PROBLEM.PolesAdjacent ? undefined : continuousCorners(points);
}

function openPath(points: Path): Path | undefined {
  if (!points.some(isPole)) return points;
  const out: WorldCoordinate[] = [];
  let before: WorldCoordinate | undefined;
  /** いま通っている極の緯度。 */
  let pole: number | undefined;
  /** 極の点を挟んだ両側を短いほうでつなぐための、残りの点のずれ（度）。 */
  let turn = 0;
  for (const point of points) {
    if (isPole(point)) {
      if (pole !== undefined && pole !== point.lat) return undefined;
      if (pole === undefined && before !== undefined) out.push(createCoordinate(before.lon, point.lat));
      pole = point.lat;
      continue;
    }
    let next = createCoordinate(point.lon + turn, point.lat);
    if (pole !== undefined) {
      const near = placedShortWay(before, next);
      turn += Math.round(near.lon - next.lon);
      next = near;
      if (before?.lon !== next.lon) out.push(createCoordinate(next.lon, pole));
      pole = undefined;
    }
    out.push(next);
    before = next;
  }
  return out;
}

/** 地図に描く仮の線。読めない線は、点を描いたとおりに結ぶ。 */
export const drawnCut = (line: KnifeLine): Path => cutPath(line) ?? line.points;
