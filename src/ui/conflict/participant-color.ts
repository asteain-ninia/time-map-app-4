// 重なりの 2 件を見分ける色見本の色。名前の無い面どうしは呼び名が同じになるので、地図で塗っている
// 色を添える。
//
// 離れていた同じ色の面を重ねたとき、手動で同じ色にしたとき、追加のツールで確定前の面は、
// 2 つの色が同じになることがある。同じか近いとき（{@link swatchesIndistinguishable}）と、
// 2 件の名前が同じときは、番号札も付ける（{@link participantTags}）。
//
// 色は、解決の途中の状態（`trialState`）から、重なりの年で読む。

import type { Conflict, ConflictTime } from '../../domain/consistency/index';
import type { FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import type { TimePoint } from '../../domain/time/time-point';
import { displayedFeatureAt } from '../live-lookup';

/** 重なりの時刻の代表（点ならその時刻、範囲なら始まり）。 */
function representativeTime(time: ConflictTime): TimePoint {
  return time.kind === 'point' ? time.at : time.from;
}

/** 地図での塗りの色（`#rrggbb`）。見つからなければ undefined。 */
export function participantFillColor(
  conflict: Conflict,
  featureId: FeatureId,
  trialState: DomainProject,
): string | undefined {
  const at = representativeTime(conflict.time);
  return displayedFeatureAt(trialState, at, featureId)?.color.fillColor;
}

/** 重なりの 2 件に添える番号札（重なりの a が ①、b が ②）。 */
export const PARTICIPANT_TAGS = ['①', '②'] as const;

/**
 * 2 つの色を「近い」とみなす距離（RGB の直線距離）。48 は、明るさが 1 段違うだけの色（#2e7d32 と
 * #388e3c は約 30）を近いとみなし、四色の配色の色どうしは近いとみなさない範囲。
 */
export const SWATCH_NEAR_DISTANCE = 48;

function parseHex(color: string): readonly [number, number, number] | undefined {
  const m = /^#?([0-9a-f]{6})$/i.exec(color.trim());
  if (m === null) return undefined;
  const n = Number.parseInt(m[1]!, 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

/**
 * 2 つの色見本で見分けられないか。色が無い・読めない・同じ・{@link SWATCH_NEAR_DISTANCE} より
 * 近いなら真。
 */
export function swatchesIndistinguishable(
  a: string | undefined,
  b: string | undefined,
): boolean {
  if (a === undefined || b === undefined) return true;
  const pa = parseHex(a);
  const pb = parseHex(b);
  // 読めない書き方の色は比べられないので、見分けられないとみなす（安全側）。
  if (pa === undefined || pb === undefined) return true;
  const d = Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]);
  return d < SWATCH_NEAR_DISTANCE;
}

/** 重なりの 2 件に付ける番号札（重なりの a・b の順）。 */
export interface ParticipantTags {
  readonly a: string;
  readonly b: string;
}

/**
 * 重なりの 2 件に番号札を付けるかを決める。付けないなら undefined。一覧の行・残す地物を選ぶ欄・
 * 小さい地図・細い重なりの図は、どれもここで決めた札を出す。
 *
 * 付けるのは、色見本か名前で 2 件を見分けられないとき。
 *  - 画面に出る名前（`names`）が同じ。色見本が違っても、どちらの色がどちらかを名前で言えない。
 *  - 色見本が同じか近い（{@link swatchesIndistinguishable}）。色見本を出さない画面
 *    （`swatches` が undefined）では、色では判定しない。
 */
export function participantTags(
  names: readonly [string, string],
  swatches: readonly [string | undefined, string | undefined] | undefined,
): ParticipantTags | undefined {
  const sameName = names[0] === names[1];
  const sameSwatch = swatches !== undefined && swatchesIndistinguishable(swatches[0], swatches[1]);
  return sameName || sameSwatch ? { a: PARTICIPANT_TAGS[0], b: PARTICIPANT_TAGS[1] } : undefined;
}
