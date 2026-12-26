// 分断線を確定できないときに画面へ出す文（FR-115）。
//
// 世界を一周する輪郭を持つ面は、分断線を延ばさずに描いた範囲だけで分ける（技術方針 §6.27）。同じ理由の断りでも
// 次にできることが普通の面と違うので、文だけをここで選ぶ。断るかどうかと理由は `checkSplittable` が決める。

import { FEATURE_KIND, type Feature } from '../feature';
import { closingEdgeCirclesWorld, hasLongEdge } from '../geo/long-edge';
import { LONGITUDE_PERIOD, unwrapRing } from '../geo/seam';
import { isWholeWorldOutline, POLE_SIDE, shapeCirclesWorld, type Shape } from '../ring';
import { isPole } from '../world-ring/pole-corner';
import { KNIFE_LINE_KIND, type KnifeLine } from './knife-line';
import { CIRCLING_SPLIT_TEXT } from './messages';
import { SPLIT_CHECK_STATUS, SPLIT_REJECT, type SplitCheckResult } from './split-geometry';

type SplitRejected = Extract<SplitCheckResult, { readonly status: typeof SPLIT_CHECK_STATUS.NotSplittable }>;

/**
 * 分断線が世界を一周するか。開いた線は、始点の 1 周先まで届くとき。途中にちょうど 180 度の辺がある閉じた線は、どちら回りか
 * 決まらないので一周と言わない（途中に頂点を配置すれば直る）。
 */
function lineCirclesWorld(line: KnifeLine): boolean {
  const points = unwrapRing([...line.points]);
  if (line.kind === KNIFE_LINE_KIND.Closed) return !hasLongEdge(points, false) && closingEdgeCirclesWorld(points);
  return points.length > 1 && Math.abs(points.at(-1)!.lon - points[0]!.lon) >= LONGITUDE_PERIOD;
}

/** 分断線の端が、土地にある極か。極は、その側の一周する輪が奇数本ある面の土地である。 */
function endsAtLandPole({ rings }: Shape, { kind, points }: KnifeLine): boolean {
  if (kind === KNIFE_LINE_KIND.Closed) return false;
  return [points[0], points.at(-1)].some((end) => {
    if (end === undefined || !isPole(end)) return false;
    const side = end.lat > 0 ? POLE_SIDE.North : POLE_SIDE.South;
    return rings.filter((ring) => ring.circlingSide === side).length % 2 === 1;
  });
}

/** 面 `target` を分断線 `line` で分けられなかったときの文。 */
export function splitRefusalText(target: Feature, line: KnifeLine, refused: SplitRejected): string {
  if (target.kind !== FEATURE_KIND.Leaf || !shapeCirclesWorld(target.shape)) return refused.message;
  switch (refused.reason) {
    case SPLIT_REJECT.DrawnLongEdge:
    case SPLIT_REJECT.SelfIntersectingCut:
      return lineCirclesWorld(line) ? CIRCLING_SPLIT_TEXT.lineCirclesWorld : refused.message;
    case SPLIT_REJECT.DoesNotPierce: {
      if (lineCirclesWorld(line)) return CIRCLING_SPLIT_TEXT.lineCirclesWorld;
      if (target.shape.rings.some(isWholeWorldOutline)) return CIRCLING_SPLIT_TEXT.notDividedWholeWorld;
      if (endsAtLandPole(target.shape, line)) return CIRCLING_SPLIT_TEXT.notDividedEndsAtPole;
      const outlines = target.shape.rings.filter((ring) => ring.circlingSide !== undefined).length;
      return outlines > 1 ? CIRCLING_SPLIT_TEXT.notDividedBetweenOutlines : CIRCLING_SPLIT_TEXT.notDivided;
    }
    default:
      return refused.message;
  }
}
