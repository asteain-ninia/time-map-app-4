// UI layer (U21 / 時刻レール): 錨の右クリック「○年に終わったことにする」（B66）の **時点** と
// **可否**。
//
// **終わらせる時点は錨の開始そのもの（月日まで）**。年に丸めてはいけない ―― 月日つきの錨
// （例「1200年6月1日」）を 1200 年 1 月 1 日に丸めると、確定の `planEnding` がその時点で
// 効いている錨を引き直すので、**選んだ錨とは別の、前の存続の区間**を終わらせてしまう
// （GPT の審査で見つかった。「1100年〜1200年2月1日」と「1200年6月1日〜」の地物で、後者の
// 最初の錨を右クリックすると、前の区間が終わり、6 月の錨は残った）。
//
// 可否も同じ時点で読む。その時点に地物が存在するかは、右の欄の［○年に終わったことにする］と同じ
// `endHereTargetOf`（存在する区間の読み取り）で、終わらせると何も残らないかは、確定と同じ `planEnding` の空打ちで
// 読む。初日だけは右欄・地図と同じ軽い判定で先に断る（判定の写しを作らない＝教訓 5.44）。

import { endRunInterval, planEnding } from '../../domain/affiliation/interval-edit';
import type { AnchorEntry } from '../../domain/anchor-series';
import { FEATURE_KIND } from '../../domain/feature';
import { existenceIntervals } from '../../domain/hierarchy/existence';
import type { DomainProject } from '../../domain/persistence/index';
import type { FeatureId } from '../../domain/ids';
import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';

import { liveExistenceIndex } from '../live-lookup';
import { endHereTargetOf } from '../property/interval-edit';

/** その錨で終わらせる時点（錨の開始。月日があれば月日まで）。 */
export function endAtAnchorTime(entry: AnchorEntry): TimePoint {
  return entry.start;
}

/**
 * その錨の時点で終わらせられない理由。終わらせられるなら null。
 * - `absent` … その時点に地物が存在しない（歴史の錨はあるが、下位領域が 1 つも存在しない集約地物など）。押しても
 *   確定（`commitEndHere` の `endHereTargetOf`）が断る。
 * - `nothing-left` … その時点に現れたばかりで、終わらせると何も残らない（既存の「終わったことにする」が断る形）。
 */
export type EndAtAnchorRefusal = 'absent' | 'nothing-left';

export function endAtAnchorRefusal(
  root: DomainProject,
  featureId: FeatureId,
  entry: AnchorEntry,
  calendar: Calendar,
): EndAtAnchorRefusal | null {
  const at = endAtAnchorTime(entry);
  const target = endHereTargetOf(root, featureId, at, calendar);
  if (target.kind === 'refused') return 'absent';
  const ownSeries = root.histories.find((h) => h.featureId === featureId)?.series;
  if (ownSeries !== undefined) {
    const cut = endRunInterval(ownSeries, target.entry.anchor.id, at, calendar);
    if (!cut.ok && cut.reason.code === 'endNotAfterStart') return 'nothing-left';
    const feature = target.entry.anchor.snapshot.features.find((f) => f.id === featureId);
    if (cut.ok && feature?.kind === FEATURE_KIND.Aggregate) {
      // B374: 子の居ない古い錨は、地物が年表に残る証拠ではない。確定が切る区間の外に
      // 実効の存続期間が一つでも残るなら、従来どおり終わらせてよい。
      const periods = existenceIntervals(liveExistenceIndex(root, calendar), featureId);
      const { start, end } = cut.interval;
      if (periods.length > 0 && periods.every((period) =>
        compare(start, period.start, calendar) <= 0 &&
        (end === null || (period.end !== null && compare(period.end, end, calendar) <= 0)),
      )) return 'nothing-left';
    }
  }
  return planEnding(root.histories, featureId, at, calendar) === null ? 'nothing-left' : null;
}
