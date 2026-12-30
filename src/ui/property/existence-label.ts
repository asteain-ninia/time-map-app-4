// 存続期間の行と、存在しない年の見出しの文。右サイドバーと詳細パネルが使う。
//
// 期間は `existenceIntervals` で求めたものを受け取る。歴史の錨の並びから数えると、下位領域の無い
// 年の集約地物まで「続く」と言ってしまう。

import type { TimeInterval } from '../../domain/affiliation/series-intervals';

import { formatTimePoint } from '../timeline/time-display';

import type { ExistenceStatus } from './existence-status';
import { PROPERTY_STRINGS } from './messages';

/**
 * 「0年 → 2000年、3000年 → 継続中」のように、存在しない期間も分かる 1 行にする。
 * どの年にも存在しなければ `undefined`。
 */
export function existenceLabelOf(intervals: readonly TimeInterval[]): string | undefined {
  if (intervals.length === 0) return undefined;
  return intervals
    .map((run) => {
      const end = run.end === null ? PROPERTY_STRINGS.existenceOpenEnd : formatTimePoint(run.end);
      return `${formatTimePoint(run.start)} → ${end}`;
    })
    .join(PROPERTY_STRINGS.existenceRunSeparator);
}

/**
 * 見ている年に存在しない理由の文。存在する年と、分からないときは null。歴史の錨はあるのに存在しない
 * 年（`cause` がある）では、その理由を示す。終了年が書かれていないので、「終わっています」とは
 * 表示しない。
 */
export function absentStateText(status: ExistenceStatus): string | null {
  switch (status.kind) {
    case 'ended': {
      const endedAt = formatTimePoint(status.endedAt);
      const reappears = status.reappearsAt === null ? null : formatTimePoint(status.reappearsAt);
      if (status.cause === null) {
        return reappears === null
          ? PROPERTY_STRINGS.endHereState(endedAt)
          : PROPERTY_STRINGS.endHereStateReappears(endedAt, reappears);
      }
      const cause = PROPERTY_STRINGS.derivedAbsenceCause(status.cause, false);
      return reappears === null
        ? PROPERTY_STRINGS.derivedEndedState(cause, endedAt)
        : PROPERTY_STRINGS.derivedEndedStateReappears(cause, endedAt, reappears);
    }
    case 'not-yet': {
      const startsAt = formatTimePoint(status.startsAt);
      return status.cause === null
        ? PROPERTY_STRINGS.notYetState(startsAt)
        : PROPERTY_STRINGS.derivedNotYetState(PROPERTY_STRINGS.derivedAbsenceCause(status.cause, false), startsAt);
    }
    case 'never':
      return status.cause === null
        ? PROPERTY_STRINGS.neverState
        : PROPERTY_STRINGS.derivedNeverState(PROPERTY_STRINGS.derivedAbsenceCause(status.cause, false));
    case 'present':
    case 'unknown':
    default:
      return null;
  }
}

/**
 * いまの期間がいつ終わるかの文。終わりが無ければ null。終了年が無くても、下位領域が無くなるなどで
 * 存在しなくなるなら、その理由を示す。
 */
export function upcomingEndText(status: ExistenceStatus): string | null {
  if (status.kind !== 'present' || status.endsAt === null) return null;
  const endsAt = formatTimePoint(status.endsAt);
  return status.endCause === null
    ? PROPERTY_STRINGS.endHereFuture(endsAt)
    : PROPERTY_STRINGS.derivedEndFuture(PROPERTY_STRINGS.derivedAbsenceCause(status.endCause, true), endsAt);
}
