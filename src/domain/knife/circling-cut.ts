// 世界を一周する分断線の読み方。閉じた分断線が世界を一周するかは、面の追加と同じ 1 本（`readCirclingDraft`）で決め、
// 半周以上の辺には同じ規則で点を足す（技術方針 §6.27）。確定・仮の線・案内の文が同じ答えを使う。
//
// 純粋（I/O・時計・乱数なし）。

import type { WorldCoordinate } from '../coordinate';
import { placedShortWay } from '../geo/long-edge';
import { quantizeCoordinate } from '../geometry/quantize';
import { POLE_SIDE } from '../ring';
import { canCircleDraft, readCirclingDraft } from '../world-ring/circling-draft';
import { circlingCoast, type CirclingRing } from '../world-ring/world-ring';
import { KNIFE_LINE_KIND, MIN_POINTS_TO_CLOSE, type KnifeLine } from './knife-line';

/**
 * 世界を一周する分断線の輪。内側は北側にする。一周しない線は null。1〜2 点で閉じた線は、利用者が一周として指定した
 * 線である。点の間は短いほうでつなぐ。日付変更線で経度が折り返しただけの線を、一周と判定しないためである。
 */
export function circlingCut({ kind, points }: KnifeLine): CirclingRing | null {
  if (kind !== KNIFE_LINE_KIND.Closed) return null;
  let previous: WorldCoordinate | undefined;
  const cells = points.map((point) => (previous = placedShortWay(previous, quantizeCoordinate(point))));
  const distinct = cells.filter((p, i) => i === 0 || p.lon !== cells[i - 1]!.lon || p.lat !== cells[i - 1]!.lat);
  // 同じ所を続けてクリックして 2 点になった線は、利用者が一周と決めた線ではない。
  if (points.length >= MIN_POINTS_TO_CLOSE && distinct.length < MIN_POINTS_TO_CLOSE) return null;
  const reading = readCirclingDraft(
    { vertices: distinct.map((coordinate) => ({ coordinate })), circledByUser: true, circlingSide: POLE_SIDE.North },
    (coordinate) => ({ coordinate }),
  );
  return reading?.ring ?? null;
}

/** ［一周の輪郭にする］で一周させられる線か。 */
export const canCircleCut = ({ kind, points }: KnifeLine): boolean =>
  kind === KNIFE_LINE_KIND.Open && canCircleDraft({ vertices: points });

/** 世界を一周する分断線を、地図の端から端まで続く線で返す。一周しない線は null。 */
export function drawnCirclingCut(line: KnifeLine): readonly WorldCoordinate[] | null {
  const ring = circlingCut(line);
  return ring === null ? null : circlingCoast(ring, { first: 0, last: 0 });
}
