// 分断線。開いた線か閉じた線かを、値として持つ。点を置く間は形を確かめず、確定のときに
// `split-geometry.ts` が確かめる。

import type { WorldCoordinate } from '../coordinate';
import { placedShortWay } from '../geo/long-edge';

export const KNIFE_LINE_KIND = {
  /** 開いた線。 */
  Open: 'open',
  /**
   * 閉じた線。内側と外側に分ける。世界を一周する線は、北側と南側に分ける（`circling-cut.ts`）。
   * 1〜2 点の線は、利用者が一周と指定したときだけ閉じる。
   */
  Closed: 'closed',
} as const;

export type KnifeLineKind = (typeof KNIFE_LINE_KIND)[keyof typeof KNIFE_LINE_KIND];

/**
 * 分断線。`points` は置いた順で、経度は連続した値のまま持つ。閉じた線でも、最初の点を最後に繰り
 * 返さない。
 */
export interface KnifeLine {
  readonly kind: KnifeLineKind;
  readonly points: readonly WorldCoordinate[];
}

export function createOpenKnifeLine(points: readonly WorldCoordinate[]): KnifeLine {
  return { kind: KNIFE_LINE_KIND.Open, points };
}

export function createClosedKnifeLine(points: readonly WorldCoordinate[]): KnifeLine {
  return { kind: KNIFE_LINE_KIND.Closed, points };
}

/** 点が 1 つも無いか。 */
export function isKnifeLineEmpty(line: KnifeLine): boolean {
  return line.points.length === 0;
}

/** クリックで線を閉じられる点の数の下限。 */
export const MIN_POINTS_TO_CLOSE = 3;

/** 開いた分断線を確定できる最少の点数。 */
export const MIN_POINTS_TO_CUT = 2;

/** 最初の点の円をクリックしたとき、線を閉じるか。円は画面の上の目印で、閉じた形そのものではない。 */
export function shouldCloseOnCircleClick(
  pointCount: number,
  clickInsideCircle: boolean,
): boolean {
  return pointCount >= MIN_POINTS_TO_CLOSE && clickInsideCircle;
}

/** 最後の点を取り消す。 */
export function withoutLastPoint(line: KnifeLine): KnifeLine {
  if (line.points.length === 0) return line;
  return { kind: line.kind, points: line.points.slice(0, -1) };
}

/** 点を足す。直前の点から短いほうでつながる周の経度に直す。 */
export function withAppendedPoint(line: KnifeLine, point: WorldCoordinate): KnifeLine {
  return { kind: line.kind, points: [...line.points, placedShortWay(line.points.at(-1), point)] };
}
